#!/usr/bin/python3
"""Chrome Native Messaging host: describe m3u8 videos and hand downloads to ffmpeg."""
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urljoin, urlsplit

# Chrome starts hosts with a minimal PATH; Homebrew lives outside it.
os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "")
LOG_DIR = os.path.expanduser("~/Library/Logs/m3u82mp4")
CODEC_NAMES = {"avc1": "H.264", "avc3": "H.264", "h264": "H.264", "hvc1": "H.265", "hev1": "H.265",
               "hevc": "H.265", "av01": "AV1", "av1": "AV1", "vp09": "VP9", "vp9": "VP9",
               "mp4a": "AAC", "aac": "AAC", "ac-3": "AC-3", "ac3": "AC-3", "ec-3": "E-AC-3",
               "eac3": "E-AC-3", "opus": "Opus", "mp3": "MP3", "flac": "FLAC"}
SECRET_HEADERS = {"cookie", "authorization"}
AUDIO_CODECS = {"AAC", "AC-3", "E-AC-3", "Opus", "MP3", "FLAC"}


def read_msg():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        sys.exit(0)
    return json.loads(sys.stdin.buffer.read(struct.unpack("=I", raw)[0]))


def send_msg(obj):
    data = json.dumps(obj).encode()
    sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)
    sys.stdout.buffer.flush()


def check_input(url, headers):
    """Trust boundary: only http(s) for ffmpeg/curl, and no CR/LF smuggled into headers."""
    if not re.match(r"https?://", url or ""):
        raise ValueError("http(s) の URL ではありません: %s" % url)
    for k, v in headers.items():
        if re.search(r"[\r\n]", k + v):
            raise ValueError("不正なヘッダー: %s" % k)


# ---- playlist parsing -------------------------------------------------------

def attrs_of(line):
    return {k: v.strip('"') for k, v in re.findall(r'([A-Z0-9-]+)=("[^"]*"|[^,]*)', line.split(":", 1)[1])}


def parse_master(text, base):
    """Variants in playlist order (position == ffmpeg's HLS program id) and audio renditions by group.
    A media playlist gives ([], {})."""
    variants, audio, pending = [], {}, None
    for line in map(str.strip, text.splitlines()):
        if line.startswith("#EXT-X-MEDIA:"):
            a = attrs_of(line)
            if a.get("TYPE") == "AUDIO" and a.get("URI"):
                audio.setdefault(a.get("GROUP-ID"), []).append(urljoin(base, a["URI"]))
        elif line.startswith("#EXT-X-STREAM-INF:"):
            pending = attrs_of(line)
        elif pending is not None and line and not line.startswith("#"):
            res = pending.get("RESOLUTION", "")
            variants.append({"index": len(variants), "url": urljoin(base, line),
                             "bandwidth": int(pending.get("BANDWIDTH") or 0),
                             "height": int(res.split("x")[1]) if "x" in res else None,
                             "codecs": pending.get("CODECS", ""), "audio": pending.get("AUDIO")})
            pending = None
    return variants, audio


def parse_media(text, base):
    duration, segments, length = 0.0, [], None
    for line in map(str.strip, text.splitlines()):
        if line.startswith("#EXTINF:"):
            duration += float(line[8:].split(",")[0] or 0)
        elif line.startswith("#EXT-X-BYTERANGE:"):
            length = int(line[17:].split("@")[0])
        elif line and not line.startswith("#"):
            segments.append((urljoin(base, line), length))
            length = None
    return {"duration": duration, "live": "#EXT-X-ENDLIST" not in text, "segments": segments}


def referenced(parsed_masters):
    """Playlist URLs some master already lists; showing them again would just duplicate it."""
    refs = set()
    for variants, audio in parsed_masters:
        refs.update(v["url"] for v in variants)
        refs.update(u for group in audio.values() for u in group)
    return refs


def codec_name(c):
    c = c.strip()
    return CODEC_NAMES.get(c.split(".")[0].lower(), c)


def codecs_label(attr):
    names = dict.fromkeys(codec_name(c) for c in attr.split(",") if c.strip())
    return " / ".join(sorted(names, key=lambda n: n in AUDIO_CODECS))  # video first


# ---- network ----------------------------------------------------------------

# `origin` below is the playlist URL the browser sent `headers` to; playlists may point at other hosts.

def headers_for(url, headers, origin):
    """Credentials go only to the server they were captured from."""
    a, b = urlsplit(url), urlsplit(origin)
    if (a.scheme, a.netloc.lower()) == (b.scheme, b.netloc.lower()):
        return headers
    return {k: v for k, v in headers.items() if k.lower() not in SECRET_HEADERS}


def curl_base(url, headers, origin, timeout=20):
    cmd = ["curl", "-sSfL", "--max-time", str(timeout), "--proto", "=http,https"]
    for k, v in headers_for(url, headers, origin).items():  # curl itself drops them on cross-host redirects
        cmd += ["-H", "%s: %s" % (k, v)]
    return cmd


def fetch(url, headers, origin):
    r = subprocess.run(curl_base(url, headers, origin) + [url], capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError("プレイリスト取得失敗: " + r.stderr.strip())
    return r.stdout


def content_total(header_text):
    """Full size from the last response's Content-Range total, else its Content-Length."""
    total = None
    for line in header_text.splitlines():
        k, _, v = line.partition(":")
        k, v = k.strip().lower(), v.strip()
        if line.startswith("HTTP/"):
            total = None  # a redirect's headers don't count
        elif k == "content-range" and v.rsplit("/", 1)[-1].isdigit():
            total = int(v.rsplit("/", 1)[-1])
        elif k == "content-length" and total is None and v.isdigit():
            total = int(v)
    return total


def remote_size(url, headers, origin):
    # 1-byte range request; --max-filesize stops servers that ignore Range from sending the whole segment.
    r = subprocess.run(curl_base(url, headers, origin) + ["-r", "0-0", "--max-filesize", "1000", "-D", "-",
                                                          "-o", "/dev/null", url], capture_output=True, text=True)
    return content_total(r.stdout) if r.returncode in (0, 63) else None


def media_bytes(media, headers, origin):
    segs = media["segments"]
    if not segs:
        return None
    if all(n is not None for _, n in segs):
        return sum(n for _, n in segs)  # exact
    # shortcut: average of 3 sampled segments x count; off if segment sizes vary wildly.
    sizes = [remote_size(u, headers, origin) for u, _ in segs[::max(1, len(segs) // 3)][:3]]
    return None if None in sizes else int(sum(sizes) / len(sizes) * len(segs))


IMAGE_MAGIC = (b"\x89PNG", b"\xff\xd8\xff", b"GIF8")


def strip_prefix(data):
    """Drop the fake image some sites put before MPEG-TS so CDNs treat segments as pictures."""
    if not data.startswith(IMAGE_MAGIC):
        return data
    for o in range(min(len(data) - 376, 1 << 16)):  # 3 sync bytes 188 apart: "PNG" itself contains a 0x47
        if data[o] == data[o + 188] == data[o + 376] == 0x47:
            return data[o:]
    return data


def is_plain_ts(text):
    """Finished, unencrypted playlist of whole TS files (no fMP4 init, no byte ranges): safe to fetch ourselves."""
    encrypted = any(l.startswith("#EXT-X-KEY") and "METHOD=NONE" not in l for l in text.splitlines())
    return ("#EXT-X-ENDLIST" in text and not encrypted
            and "#EXT-X-MAP" not in text and "#EXT-X-BYTERANGE" not in text)


def get_segment(url, headers, origin, first_bytes=None):
    # Retries cover CDNs that cut a transfer short (curl exit 18) or stall (< 1 KB/s for 30 s).
    cmd = curl_base(url, headers, origin, timeout=300) + ["--retry", "5", "--retry-all-errors", "--retry-delay", "2",
                                                          "--speed-limit", "1024", "--speed-time", "30"]
    if first_bytes:
        cmd += ["-r", "0-%d" % (first_bytes - 1)]
    r = subprocess.run(cmd + [url], capture_output=True)
    if r.returncode:
        raise RuntimeError("セグメント取得失敗 (curl %d): %s" % (r.returncode, r.stderr.decode(errors="replace").strip()))
    return r.stdout


def segment_streams(media, headers, origin):
    """Codec/height from the start of the first segment, read locally so a fake image header can't fool ffprobe."""
    try:
        data = strip_prefix(get_segment(media["segments"][0][0], headers, origin, first_bytes=2000000))
        with tempfile.NamedTemporaryFile(suffix=".ts") as tmp:
            tmp.write(data)
            tmp.flush()
            r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,codec_name,height",
                                "-of", "json", tmp.name], capture_output=True, text=True, timeout=60)
        return json.loads(r.stdout or "{}").get("streams", [])
    except (IndexError, RuntimeError, subprocess.TimeoutExpired, ValueError):
        return []


def input_opts(headers, origin):
    # Sites disguise TS segments as e.g. ".image"; ffmpeg's extension checks reject them. Relaxing
    # them is safe only because protocol_whitelist already stops playlists from reaching local files.
    # ffmpeg sends -headers to every host, so cookies go through -cookies, which is scoped by domain.
    # shortcut: Authorization has no scoped option and is dropped here; fetch the segments ourselves
    # if a site needs it for fMP4 / encrypted / live streams.
    cookies = [c.strip() for k, v in headers.items() if k.lower() == "cookie" for c in v.split(";") if c.strip()]
    host = urlsplit(origin).hostname
    return (["-protocol_whitelist", "http,https,tls,tcp,crypto,data",
             "-allowed_segment_extensions", "ALL", "-extension_picky", "0",
             "-headers", "".join("%s: %s\r\n" % (k, v) for k, v in headers.items() if k.lower() not in SECRET_HEADERS)]
            + (["-cookies", "\n".join("%s; path=/; domain=%s" % (c, host) for c in cookies)] if cookies else []))


def probe_streams(url, headers, origin):
    try:
        r = subprocess.run(["ffprobe", "-v", "error"] + input_opts(headers, origin)
                           + ["-show_entries", "stream=codec_type,codec_name,height", "-of", "json", url],
                           capture_output=True, text=True, timeout=60)
        return json.loads(r.stdout or "{}").get("streams", [])
    except (subprocess.TimeoutExpired, ValueError):
        return []


# ---- probe: what the popup shows ---------------------------------------------

def probe(items):
    for it in items:
        check_input(it.get("url"), it.get("headers") or {})
    known, cache = {}, {}  # playlist texts already fetched; parsed playlists with sizes

    def media(url, headers, origin):  # shared by variants; races only duplicate work
        if url not in cache:
            m = parse_media(known.get(url) or fetch(url, headers, origin), url)
            m["bytes"] = media_bytes(m, headers, origin)
            cache[url] = m
        return cache[url]

    def variant_info(task):
        v, audio_urls, headers, origin = task
        info = {"index": v["index"], "bandwidth": v["bandwidth"], "height": v["height"],
                "codecs": codecs_label(v["codecs"]), "bytes": None, "duration": None, "live": False}
        try:
            parts = [media(v["url"], headers, origin)] + [media(u, headers, origin) for u in audio_urls]
        except RuntimeError:
            return info  # still downloadable; just no details
        sizes = [p["bytes"] for p in parts]
        info.update(duration=parts[0]["duration"], live=parts[0]["live"],
                    bytes=None if None in sizes else sum(sizes))
        if info["height"] is None or not info["codecs"]:  # playlist didn't say; ask ffprobe
            with ThreadPoolExecutor(2) as p:  # own pool: blocking on the outer one could deadlock
                found = sum(p.map(lambda m: segment_streams(m, headers, origin), parts[:2]), [])
            # fMP4 segments need their init section, which only ffprobe's HLS reader fetches
            found = found or sum((probe_streams(u, headers, origin) for u in [v["url"]] + audio_urls[:1]), [])
            streams = sorted(found, key=lambda s: s.get("codec_type") != "video")
            info["height"] = info["height"] or next((s.get("height") for s in streams if s.get("height")), None)
            info["codecs"] = info["codecs"] or " / ".join(dict.fromkeys(codec_name(s.get("codec_name", ""))
                                                                       for s in streams if s.get("codec_name")))
        return info

    with ThreadPoolExecutor(8) as pool:
        def get_text(it):
            try:
                return fetch(it["url"], it.get("headers") or {}, it["url"])
            except RuntimeError as e:
                return e
        texts = list(pool.map(get_text, items))
        known.update((it["url"], t) for it, t in zip(items, texts) if isinstance(t, str))
        parsed = [parse_master(t, it["url"]) if isinstance(t, str) else ([], {}) for it, t in zip(items, texts)]
        refs = referenced(parsed)
        entries, tasks = [], []
        for it, text, (variants, audio) in zip(items, texts, parsed):
            if not isinstance(text, str):
                entries.append({"url": it["url"], "error": str(text)})
                continue
            if not variants:
                if it["url"] in refs:
                    continue
                # A plain media playlist is ffmpeg's program 0.
                variants = [{"index": 0, "url": it["url"], "bandwidth": 0, "height": None, "codecs": "", "audio": None}]
            entry = {"url": it["url"], "variants": []}
            entries.append(entry)
            tasks += [(entry, (v, audio.get(v["audio"], []), it.get("headers") or {}, it["url"])) for v in variants]
        for (entry, _), info in zip(tasks, pool.map(variant_info, [t for _, t in tasks])):
            entry["variants"].append(info)
    for e in entries:
        e.get("variants", []).sort(key=lambda v: (v["height"] or 0, v["bandwidth"]), reverse=True)
    return {"entries": entries}


# ---- download -----------------------------------------------------------------

def ffmpeg_args(url, headers, index, out):
    p = "0:p:%d" % int(index)
    return (["ffmpeg", "-hide_banner", "-nostdin", "-y"] + input_opts(headers, url) + ["-i", url,
            "-map", p + ":v?", "-map", p + ":a?", "-c", "copy", out])


def mux_args(inputs, out):
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-y"]
    for path in inputs:
        cmd += ["-i", path]
    cmd += ["-map", "0:v?", "-map", "0:a?"]
    for i in range(1, len(inputs)):
        cmd += ["-map", "%d:a?" % i]  # separate audio renditions
    return cmd + ["-c", "copy", out]


def tracks_for(url, headers, index):
    """(url, playlist text) of the chosen variant and its audio renditions."""
    text = fetch(url, headers, url)
    variants, audio = parse_master(text, url)
    if not variants:
        return [(url, text)]
    v = variants[int(index)]
    return [(u, fetch(u, headers, url)) for u in [v["url"]] + audio.get(v["audio"], [])]


def fetch_track(media, headers, origin, path, label):
    segs = media["segments"]
    with open(path, "wb") as f, ThreadPoolExecutor(4) as pool:
        for i in range(0, len(segs), 8):  # ordered batches keep memory bounded
            for data in pool.map(lambda s: strip_prefix(get_segment(s[0], headers, origin)), segs[i:i + 8]):
                f.write(data)
            print("%s: %d/%d segments" % (label, min(i + 8, len(segs)), len(segs)), flush=True)


def safe_name(title):
    return (re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", title or "").strip()[:100] or "video") + ".mp4"


def human_size(n):
    return "%.2f GB" % (n / 1e9) if n >= 1e9 else "%.1f MB" % (n / 1e6)  # decimal, like Finder


def osa(lines, *args):
    """Run AppleScript with values passed as argv, never spliced into the script (or, after --, read as options)."""
    cmd = ["osascript", "-e", "on run argv"]
    for line in lines:
        cmd += ["-e", line]
    return subprocess.run(cmd + ["-e", "end run", "--"] + list(args), capture_output=True, text=True)


def notify(msg):
    osa(['display notification (item 1 of argv) with title "m3u82mp4"'], msg)


def ask_save_path(default_name):
    r = osa(["activate",
             'POSIX path of (choose file name with prompt "保存先を選択" default name (item 1 of argv))'],
            default_name)
    path = r.stdout.strip()
    if not path:
        return None  # user cancelled
    return path if path.lower().endswith(".mp4") else path + ".mp4"


def download(msg):
    url, headers = msg.get("url"), msg.get("headers") or {}
    check_input(url, headers)
    out = ask_save_path(safe_name(msg.get("title")))
    if not out:
        return {"ok": False, "cancelled": True}
    os.makedirs(LOG_DIR, exist_ok=True)
    log = open(os.path.join(LOG_DIR, os.path.basename(out) + ".log"), "w")
    job = {"url": url, "headers": headers, "index": int(msg.get("index", 0)), "out": out}
    # Detached so it outlives this host, which Chrome stops once we reply.
    subprocess.Popen([sys.executable, os.path.abspath(__file__), "--run", json.dumps(job)],
                     stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    notify("ダウンロード開始: " + os.path.basename(out))
    return {"ok": True, "path": out}


def run_download(job):
    url, headers, index, out = job["url"], job["headers"], job["index"], job["out"]
    parts = []
    try:
        tracks = tracks_for(url, headers, index)
        if all(is_plain_ts(text) for _, text in tracks):
            # Our own fetch: retries cut-off segments and strips fake image headers; ffmpeg only remuxes.
            print("mode: segment fetch", flush=True)
            for n, (u, text) in enumerate(tracks):
                parts.append("%s.part%d.ts" % (out, n))
                fetch_track(parse_media(text, u), headers, url, parts[-1], "track %d" % n)
            rc = subprocess.call(mux_args(parts, out))
        else:  # fMP4 / encrypted / byte ranges / live: ffmpeg's HLS reader handles these
            print("mode: ffmpeg hls", flush=True)
            rc = subprocess.call(ffmpeg_args(url, headers, index, out))
    except Exception as e:  # log it; the notification below tells the user
        print("error: %s" % e, flush=True)
        rc = 1
    finally:
        for p in parts:
            if os.path.exists(p):
                os.remove(p)
    name = os.path.basename(out)
    if rc == 0:
        notify("完了: %s（%s）" % (name, human_size(os.path.getsize(out))))
    else:
        notify("失敗 (ログ: ~/Library/Logs/m3u82mp4): " + name)
    return rc


def handle(msg):
    if msg.get("action") == "probe":
        return probe(msg.get("items") or [])
    if msg.get("action") == "download":
        return download(msg)
    raise ValueError("unknown action")


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "--run":
        sys.exit(run_download(json.loads(sys.argv[2])))
    msg = read_msg()
    try:
        send_msg(handle(msg))
    except Exception as e:  # report every failure to the popup/user instead of a silent disconnect
        if msg.get("action") == "download":
            notify("エラー: %s" % e)
        send_msg({"error": str(e)})
