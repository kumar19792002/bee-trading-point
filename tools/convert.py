#!/usr/bin/env python3
"""Turn histdata.com XAUUSD 1-minute zips into the data files the app loads.

    python3 convert.py [folder with the zips]

Without a folder it uses the app's own "zips" folder, or the folder that holds the app
if "zips" is empty.

Only the Python standard library is used. Zips are read directly and one at a
time, so memory stays small. Add new zips and run it again.

Clock: histdata describes its stamps as fixed EST. In the XAUUSD files they are not.
The 17:00-18:00 daily break and the 08:30 payrolls spike show that
  * up to 2018 the stamps are already New York wall time;
  * from 2019 they are London time minus 5 hours, which is one hour behind New
    York in the weeks when the US is on summer time and Europe is not.
Everything is written as New York wall time, in minutes since 1970-01-01.
"""
import base64
import calendar
import datetime as dt
import io
import json
import os
import re
import sys
import zipfile

EPOCH = dt.date(1970, 1, 1).toordinal()
LONDON_CLOCK_FROM = 2019


def day_number(y, m, d):
    return dt.date(y, m, d).toordinal() - EPOCH


def nth_sunday(y, m, n):
    first = dt.date(y, m, 1)
    return day_number(y, m, 1 + (6 - first.weekday()) % 7 + 7 * (n - 1))


def last_sunday(y, m):
    last = dt.date(y, m, calendar.monthrange(y, m)[1])
    return last.toordinal() - EPOCH - (last.weekday() + 1) % 7


def us_only_dst_days(y):
    """Day ranges [a, b) when the US is on summer time and Europe is not."""
    return ((nth_sunday(y, 3, 2), last_sunday(y, 3)),
            (last_sunday(y, 10), nth_sunday(y, 11, 1)))


def to_new_york(day, minute, y, ranges):
    if y >= LONDON_CLOCK_FROM and any(a <= day < b for a, b in ranges):
        minute += 60
    return day * 1440 + minute


def encode(rows):
    """Delta + varint, then base64. Prices are integers in 0.001 dollars."""
    out = bytearray()

    def uv(n):
        while n > 127:
            out.append(n & 127 | 128)
            n >>= 7
        out.append(n)

    def sv(n):
        uv(n * 2 if n >= 0 else -n * 2 - 1)

    pt = pc = 0
    for t, o, h, l, c in rows:
        uv(t - pt)
        sv(o - pc)
        sv(c - o)
        uv(h - max(o, c))
        uv(min(o, c) - l)
        pt, pc = t, c
    return base64.b64encode(bytes(out)).decode()


def write_js(path, name, rows):
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        f.write('GOLD.put(%s,%d,"%s");\n' % (json.dumps(name), len(rows), encode(rows)))
    os.replace(tmp, path)


def find_sources(folder):
    """One zip per period: repeat downloads and months covered by a year are skipped."""
    found = {}
    for fn in sorted(os.listdir(folder)):
        if not fn.lower().endswith('.zip'):
            continue
        path = os.path.join(folder, fn)
        try:
            with zipfile.ZipFile(path) as z:
                csvs = [i for i in z.infolist() if i.filename.lower().endswith('.csv')]
        except zipfile.BadZipFile:
            print('  ! %s is not a readable zip, skipped' % fn)
            continue
        for info in csvs:
            m = re.search(r'XAUUSD_M1_(\d{4,6})\.csv$', info.filename, re.I)
            if not m:
                print('  ! %s: "%s" is not an XAUUSD 1-minute file, skipped' % (fn, info.filename))
                continue
            key = m.group(1)
            if key in found:
                print('  - %s repeats %s, using the larger one' % (fn, key))
                if info.file_size <= found[key][2]:
                    continue
            found[key] = (path, info.filename, info.file_size)
    for key in list(found):
        if len(key) == 6 and key[:4] in found:
            del found[key]
    return sorted(found.items())


def read_rows(path, member):
    """Bars in New York time. Rows sharing a minute are merged in file order."""
    bars, bad = {}, 0
    ranges_for = {}
    days = {}
    with zipfile.ZipFile(path) as z, z.open(member) as raw:
        for line in io.TextIOWrapper(raw, 'ascii', 'replace'):
            line = line.strip()
            if not line:
                continue
            p = line.split(',')
            try:
                d = days.get(p[0])
                if d is None:
                    y, mo, da = (int(x) for x in p[0].split('.'))
                    d = days[p[0]] = (day_number(y, mo, da), y)
                    ranges_for.setdefault(y, us_only_dst_days(y))
                t = to_new_york(d[0], int(p[1][:2]) * 60 + int(p[1][3:5]), d[1], ranges_for[d[1]])
                o, h, l, c = (int(round(float(x) * 1000)) for x in p[2:6])
                if not (0 < l <= min(o, c) and h >= max(o, c)):
                    raise ValueError
            except (ValueError, IndexError):
                bad += 1
                continue
            b = bars.get(t)
            if b is None:
                bars[t] = [t, o, h, l, c]
            else:
                b[2] = max(b[2], h)
                b[3] = min(b[3], l)
                b[4] = c
    return [bars[t] for t in sorted(bars)], bad


def month_of(t):
    d = dt.date.fromordinal(t // 1440 + EPOCH)
    return '%04d-%02d' % (d.year, d.month)


def missing_hours(rows):
    """Whole hours without bars inside a trading day, not counting the 17:00 break.

    Longer silences (over 6 hours) are weekends and holidays.
    """
    n = 0
    for a, b in zip(rows, rows[1:]):
        if 60 < b[0] - a[0] <= 360:
            n += sum(1 for h in range(a[0] // 60 + 1, b[0] // 60) if h % 24 != 17)
    return n


def clock_ok(rows):
    """True when 17:25-17:55 New York is quiet, i.e. the clock conversion is right."""
    traded, during_break = set(), set()
    for r in rows:
        day, minute = divmod(r[0], 1440)
        traded.add(day)
        if 1045 <= minute < 1075:
            during_break.add(day)
    return len(during_break) <= 0.4 * len(traded)


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    app = os.path.dirname(here)
    own = os.path.join(app, 'zips')
    if len(sys.argv) > 1:
        src = sys.argv[1]
    elif os.path.isdir(own) and any(f.lower().endswith('.zip') for f in os.listdir(own)):
        src = own
    else:
        src = os.path.dirname(app)
    out = os.path.join(app, 'data')
    os.makedirs(out, exist_ok=True)
    sources = find_sources(src)
    if not sources:
        sys.exit('No XAUUSD 1-minute zips from histdata.com (MetaTrader format) found in:\n  ' + src)

    months, hourly, last_t = [], [], -1
    for key, (path, member, _) in sources:
        rows, bad = read_rows(path, member)
        rows = [r for r in rows if r[0] > last_t]
        if not rows:
            continue
        last_t = rows[-1][0]
        if not clock_ok(rows):
            print('  ! %s: the daily break is not at 17:00 New York. Check its clock.' % key)
        groups = {}
        for r in rows:
            groups.setdefault(month_of(r[0]), []).append(r)
            hr = r[0] - r[0] % 60
            if hourly and hourly[-1][0] == hr:
                b = hourly[-1]
                b[2], b[3], b[4] = max(b[2], r[2]), min(b[3], r[3]), r[4]
            else:
                hourly.append([hr] + r[1:])
        for name, rs in sorted(groups.items()):
            write_js(os.path.join(out, name + '.js'), name, rs)
            months.append([name, len(rs), rs[0][0], rs[-1][0], missing_hours(rs)])
        print('  %s: %d minutes%s' % (key, len(rows), ', %d bad rows skipped' % bad if bad else ''))

    write_js(os.path.join(out, 'hourly.js'), 'hourly', hourly)
    with open(os.path.join(out, 'index.js'), 'w') as f:
        f.write('GOLD.index(%s);\n' % json.dumps(months, separators=(',', ':')))
    holes = [m for m in months if m[4] >= 10]
    print('Done: %d months, %s to %s.' % (len(months), months[0][0], months[-1][0]))
    if holes:
        print('Months with 10+ missing hours in the source: ' + ', '.join('%s (%d)' % (m[0], m[4]) for m in holes))


if __name__ == '__main__':
    main()
