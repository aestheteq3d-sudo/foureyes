# Where the images come from

`banner.html` and `flow.html` are the sources for the four PNGs in `docs/`. They are plain
HTML so that regenerating them needs no toolchain and no dependency to go stale: any
Chromium-based browser already on the machine can do it from the command line.

Each file carries both palettes. Append `?dark` to the URL and a one-line script swaps the
CSS variables; without it you get the light version. That is what gives the README a pair
of images per graphic, so neither one glares in the other's colour scheme.

## Regenerating

Point `$EDGE` (or `$CHROME`) at a Chromium-based browser and run, from the repository root:

```bash
"$EDGE" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
        --window-size=1200,260 --screenshot=docs/banner-light.png \
        "file://$PWD/docs/art/banner.html"

"$EDGE" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
        --window-size=1200,260 --screenshot=docs/banner-dark.png \
        "file://$PWD/docs/art/banner.html?dark"

"$EDGE" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
        --window-size=1200,384 --screenshot=docs/flow-light.png \
        "file://$PWD/docs/art/flow.html"

"$EDGE" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
        --window-size=1200,384 --screenshot=docs/flow-dark.png \
        "file://$PWD/docs/art/flow.html?dark"
```

`--force-device-scale-factor=2` is what makes them sharp on a high-density display. The
`--window-size` values are the measured heights of the graphics; if you edit the HTML and
the content grows, raise them or the screenshot will clip. Fonts are the system sans stack,
so the same file renders slightly differently on Windows and Linux. Both are fine, but it
means a regenerated PNG will rarely be byte-identical to the one it replaces.

## A note on the numbers

`flow.html` quotes real behaviour, not illustrative pseudocode. The identity derivation is
`src/index.mjs`, the atomic claim is the `UPDATE ... WHERE ... run_status IS NULL` in
`src/store.mjs` and `src/store-postgres.mjs`, and "denied or expired means the call throws"
is the `throw new NotApproved(req)` that catches every status other than `approved`. If any
of those change, the diagram is wrong and should be regenerated with them.

Colours match the approval page in `src/server.mjs`: green for approve, red for deny.

## Screenshots

`pending.png` and `confirm.png` are the approval page itself, captured from a running
server rather than mocked up. None of these files ship in the npm package; `files` in
`package.json` keeps the tarball to source, types, the binary and the three text files.

## The social preview card

`social.html` makes `social-light.png` and `social-dark.png`: the 1280x640 card GitHub
shows when the repository is linked in Slack, X, iMessage and the like. It renders at
scale 1, not 2, because GitHub caps that upload at 1MB and a 2560x1280 PNG can exceed it.

```bash
"$EDGE" --headless=new --disable-gpu --hide-scrollbars \
        --window-size=1280,640 --screenshot=docs/social-light.png \
        "file://$PWD/docs/art/social.html"

"$EDGE" --headless=new --disable-gpu --hide-scrollbars \
        --window-size=1280,640 --screenshot=docs/social-dark.png \
        "file://$PWD/docs/art/social.html?dark"
```

Link previews crop to several different aspect ratios depending on who is rendering them,
so the card keeps everything that matters well inside the middle and leaves the border
empty on purpose. It looks like wasted space in the file and is the reason nothing gets
cut off in a feed.

GitHub has no API for this image. It is uploaded by hand, once, under
Settings > General > Social preview, and it does not live in the repository's git history
the way these PNGs do.

`social-dark.png` is the one uploaded to the repository. Both are kept, because the card
GitHub serves is not visible in git and a later change would otherwise have no record of
which of the two it replaced.
