# Bee Trading Point

Practice trading gold (XAU/USD) on past prices, one candle at a time. It runs in your browser from a folder on your computer. No account, no server, nothing to pay.

![Bee Trading Point](screenshot.png)

## Download

**[Download Bee Trading Point](https://github.com/kumar19792002/bee-trading-point/archive/refs/heads/main.zip)** (about 31 MB, gold prices from March 2009 to 13 November 2026 included)

1. Unzip it.
2. Double-click `index.html`. Chrome, Brave and Edge are the best choices.

Keep all the files together in one folder.

## Add newer prices

1. On [histdata.com](https://www.histdata.com/), download **MetaTrader**, **M1 (1 Minute Bar)** zips for **XAU/USD**. The update rebuilds everything from the zips it finds, so get every year and month you want to keep. Do not unzip them.
2. Put them in the `zips` folder.
3. Double-click `Update data.command` on a Mac, or `Update data.bat` on Windows, then reload the page. It needs [Python 3](https://www.python.org/downloads/). If a Mac blocks it, open Terminal in this folder and run `python3 tools/convert.py`.

## What it does

- Replay from any date with future candles hidden: step forward, step back, 11 speeds, or real-time Live mode
- 1m, 5m, 15m, 30m, 1H, 4H and 1D candles, all built from the 1-minute data
- EMA, traditional pivot points, and Asia, London and New York session boxes
- One-click Buy and Sell, limit and stop orders, and draggable stop and target with $ risk and R:R
- A trade log that fills itself, with results by session and CSV export
- Lines, rays, rectangles, text, and long and short position tools
- New York, UTC, London or local time

Press `?` in the app for shortcuts.

## Good to know

- Your drawings, trades and settings stay in your own browser. Use Settings > Save backup to keep a copy.
- Live mode invents the movement inside each minute, because the data has only one open, high, low and close per minute.
- The source files are missing many hours between 20 February and 28 July 2023.
- Spread and commission are not included. If one minute touches both your stop and your target, it counts as a stop.
- This is a practice tool, not financial advice.

Price data comes from [histdata.com](https://www.histdata.com/), which offers it free and without any warranty. It belongs to its owners and is not covered by any license in this repository.

Third-party notices are in [NOTICE.txt](NOTICE.txt).
