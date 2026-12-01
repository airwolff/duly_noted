"""Probe one Town Hall Streams meeting: find its HLS URL, check CORS for our
origin, measure duration and estimate size from declared bandwidth.
Reads only playlists and a 1 KB range of one segment; downloads no meeting."""
import re
import sys
import urllib.parse
import urllib.request

UA = {"User-Agent": "Mozilla/5.0"}
ORIGIN = "https://duly-noted.pages.dev"


def get(u, hdr=None):
    r = urllib.request.Request(u, headers={**UA, **(hdr or {})})
    with urllib.request.urlopen(r, timeout=40) as resp:
        return resp.status, dict(resp.headers), resp.read()


loc, vid, label = sys.argv[1], sys.argv[2], sys.argv[3]
page = f"https://townhallstreams.com/stream.php?location_id={loc}&id={vid}"
st, _, body = get(page)
s = body.decode("utf-8", "replace")
m3u8s = [
    u
    for u in dict.fromkeys(re.findall(r'https?://[^"\'\s<>]+?playlist\.m3u8', s))
    if "sample.mp4" not in u and "cdn.townhallstreams.com" in u
]
print(f"[{label}] page {st} {page}")
if not m3u8s:
    print("   no meeting m3u8 on page")
for u in m3u8s[:1]:
    print("   m3u8:", u)
    try:
        st, h, b = get(u, {"Origin": ORIGIN, "Referer": ORIGIN + "/"})
        print("   master", st, "ACAO=", h.get("Access-Control-Allow-Origin"))
        txt = b.decode()
        bw = re.findall(r"BANDWIDTH=(\d+)", txt)
        print("   bandwidths:", bw)
        child = [l for l in txt.splitlines() if l and not l.startswith("#")]
        cu = urllib.parse.urljoin(u, child[0])
        st, h, b = get(cu, {"Origin": ORIGIN})
        t2 = b.decode()
        durs = [float(x) for x in re.findall(r"#EXTINF:([\d.]+)", t2)]
        segs = [l for l in t2.splitlines() if l and not l.startswith("#")]
        print("   chunklist", st, "ACAO=", h.get("Access-Control-Allow-Origin"), "duration_s=", round(sum(durs)))
        su = urllib.parse.urljoin(cu, segs[len(segs) // 2])
        r = urllib.request.Request(su, headers={**UA, "Origin": ORIGIN, "Range": "bytes=0-1023"})
        with urllib.request.urlopen(r, timeout=40) as resp:
            print("   mid-segment", resp.status, "ACAO=", resp.headers.get("Access-Control-Allow-Origin"), "bytes", len(resp.read()))
        if bw and durs:
            print(f"   est size MB = {int(bw[0]) * sum(durs) / 8 / 1e6:.0f}")
    except Exception as e:  # report and continue: an error is a finding
        print("   ERR", type(e).__name__, e)
