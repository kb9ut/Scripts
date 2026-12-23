"""Run: python3 tests/test_host.py"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "host"))
import m3u82mp4_host as h  # noqa: E402

BASE = "https://cdn.example/v/master.m3u8"
MASTER = """#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="en",URI="audio/a.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2",AUDIO="aud"
360.m3u8
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,URI="iframe.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=5200000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud"
https://other.example/1080.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=64000,CODECS="mp4a.40.2"
audio_only.m3u8
"""

# master: index keeps playlist order (= ffmpeg program id), I-frame lines ignored, URIs resolved
variants, audio = h.parse_master(MASTER, BASE)
assert [v["index"] for v in variants] == [0, 1, 2]
assert variants[0]["url"] == "https://cdn.example/v/360.m3u8"
assert variants[1]["url"] == "https://other.example/1080.m3u8"
assert (variants[1]["height"], variants[2]["height"]) == (1080, None)
assert audio == {"aud": ["https://cdn.example/v/audio/a.m3u8"]}
assert h.parse_master("#EXTM3U\n#EXTINF:6,\nseg0.ts\n", BASE) == ([], {})

# codec labels
assert h.codecs_label(variants[1]["codecs"]) == "H.264 / AAC"
assert h.codecs_label("hvc1.1.6.L120,ec-3") == "H.265 / E-AC-3"
assert h.codecs_label("") == ""
assert h.codecs_label("mp4a.40.2,avc1.42c01e") == "H.264 / AAC"  # video first, whatever the order

# media playlist: duration, byteranges (PNG-prefixed segments), VOD vs live
MEDIA = """#EXTM3U
#EXTINF:5.0,
#EXT-X-BYTERANGE:100@70
seg1.image
#EXTINF:4.5,
#EXT-X-BYTERANGE:200@70
seg2.image
#EXT-X-ENDLIST
"""
m = h.parse_media(MEDIA, BASE)
assert m["duration"] == 9.5 and not m["live"]
assert m["segments"] == [("https://cdn.example/v/seg1.image", 100), ("https://cdn.example/v/seg2.image", 200)]
assert h.media_bytes(m, {}, BASE) == 300  # exact from BYTERANGE, no network
live = h.parse_media("#EXTM3U\n#EXTINF:6,\na.ts\n", BASE)
assert live["live"] and live["segments"] == [("https://cdn.example/v/a.ts", None)]
assert h.media_bytes({"segments": []}, {}, BASE) is None

# total size from a ranged request, through a redirect; servers that ignore Range send Content-Length
assert h.content_total("HTTP/1.1 302 Found\r\nContent-Length: 0\r\n\r\n"
                       "HTTP/2 206\r\ncontent-length: 1\r\ncontent-range: bytes 0-0/12345\r\n") == 12345
assert h.content_total("HTTP/2 206\r\ncontent-range: bytes 0-0/12345\r\ncontent-length: 1\r\n") == 12345
assert h.content_total("HTTP/2 200\r\ncontent-length: 999\r\n") == 999
assert h.content_total("HTTP/2 200\r\n") is None

# playlists a master already covers are hidden; unrelated ones stay
refs = h.referenced([(variants, audio), ([], {})])
assert "https://other.example/1080.m3u8" in refs and "https://cdn.example/v/audio/a.m3u8" in refs
assert "https://elsewhere.example/x.m3u8" not in refs

# ffmpeg command
args = h.ffmpeg_args("https://x/m.m3u8", {"Referer": "https://site/"}, 1, "/tmp/o.mp4")
assert args[args.index("-headers") + 1] == "Referer: https://site/\r\n"
assert args[-7:] == ["-map", "0:p:1:v?", "-map", "0:p:1:a?", "-c", "copy", "/tmp/o.mp4"], args
# sites disguise TS segments as ".image" (PNG-prefixed); ffmpeg must not reject them by extension
assert args[args.index("-allowed_segment_extensions") + 1] == "ALL"
assert args[args.index("-extension_picky") + 1] == "0"
assert args.index("-extension_picky") < args.index("-i")  # demuxer options must precede the input

# credentials stay on the server they were captured from
SECRETS = {"Referer": "https://site/", "Cookie": "a=1; b=2", "authorization": "Bearer t"}
assert h.headers_for("https://CDN.example/v/seg.ts", SECRETS, BASE) == SECRETS
for other in ["https://other.example/seg.ts", "http://cdn.example/seg.ts", "https://cdn.example:8443/seg.ts",
              "https://cdn.example.evil.example/seg.ts", "https://cdn.example@evil.example/seg.ts"]:
    assert h.headers_for(other, SECRETS, BASE) == {"Referer": "https://site/"}, other
assert "Cookie: a=1; b=2" not in h.curl_base("https://other.example/seg.ts", SECRETS, BASE)
args = h.ffmpeg_args(BASE, SECRETS, 0, "/tmp/o.mp4")  # ffmpeg: cookies scoped by domain, no secrets in -headers
assert args[args.index("-headers") + 1] == "Referer: https://site/\r\n"
assert args[args.index("-cookies") + 1] == "a=1; path=/; domain=cdn.example\nb=2; path=/; domain=cdn.example"

# a page title starting with "-" must reach AppleScript as text, not as an osascript option
if sys.platform == "darwin":
    assert h.osa(["return item 1 of argv"], "-e beep.mp4").stdout == "-e beep.mp4\n"

# fake image header before MPEG-TS (no BYTERANGE to skip it) is stripped; real TS is untouched
TS = (b"\x47" + b"\x00" * 187) * 3
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 62  # 70 bytes, like the real sites
assert h.strip_prefix(PNG + TS) == TS
assert h.strip_prefix(TS) == TS
assert h.strip_prefix(PNG + b"no ts here") == PNG + b"no ts here"  # unknown: leave for ffmpeg to report

# which path: own segment fetcher only for plain, finished, unencrypted TS playlists
PLAIN = "#EXTM3U\n#EXTINF:5,\na.image\n#EXT-X-ENDLIST\n"
assert h.is_plain_ts(PLAIN)
assert h.is_plain_ts(PLAIN.replace("#EXTINF", '#EXT-X-KEY:METHOD=NONE\n#EXTINF'))
assert not h.is_plain_ts(PLAIN.replace("#EXTINF", '#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF'))
assert not h.is_plain_ts(PLAIN.replace("#EXTINF", '#EXT-X-MAP:URI="init.mp4"\n#EXTINF'))  # fMP4
assert not h.is_plain_ts(MEDIA)  # BYTERANGE: ffmpeg handles it
assert not h.is_plain_ts(PLAIN.replace("#EXT-X-ENDLIST\n", ""))  # live

# muxing fetched tracks: video+audio from the first, audio from separate renditions
assert h.mux_args(["/t/v.ts", "/t/a.ts"], "/o.mp4") == [
    "ffmpeg", "-hide_banner", "-nostdin", "-y", "-i", "/t/v.ts", "-i", "/t/a.ts",
    "-map", "0:v?", "-map", "0:a?", "-map", "1:a?", "-c", "copy", "/o.mp4"]

# trust boundary
for bad_url, bad_headers in [("file:///etc/passwd", {}), ("https://x/m.m3u8", {"Referer": "a\r\nX: y"})]:
    try:
        h.check_input(bad_url, bad_headers)
        raise AssertionError("accepted " + bad_url)
    except ValueError:
        pass

assert h.safe_name('a/b:c "d"') == "a_b_c _d_.mp4"
assert h.safe_name("") == "video.mp4"
assert h.human_size(260596546) == "260.6 MB" and h.human_size(2790000000) == "2.79 GB"
print("ok")
