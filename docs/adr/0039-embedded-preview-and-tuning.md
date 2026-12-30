# ADR 0039: Web apps open inside DevOS, and design choices are made by tuning the real page

## Status
Proposed (2026-12-25). Extends ADR 0016: Preview opens in the app, with the browser as the fallback.

## Context
Asked by voice on 2026-12-25: to pick colors, roundness, spacing, positions, sounds, icons and the like by "configuring and picking things to see what I like and what I don't like", inside DevOS and "embedded", without going to a browser. New kinds of choices must not need a new screen. Web apps only for now, and DevOS's own look stays as it is.

## Decision
1. **Preview opens in a web view in the app** (`webview_flutter`), on the phone and in the Mac app. "Open in browser" stays, in the list and on every embedded page. A previewed app gets no way to talk to DevOS.
2. **Tuning is one web page, served by the companion on the preview's own address** (`/__devos/tune/<id>`), with the real app in a frame and the controls beside it. The phone, the Mac app and a browser all show the same page, so a new kind of control needs no new app. It is read per request, like the terminal page.
3. **Claude picks the controls** with a tool, `offer_tuning`, in full-access chats and attended builds. Four kinds cover what was asked: `color` (a knob), `size` (a slider), `pick` (samples to flip through, like or skip: sounds, icons, fonts, layouts) and `order` (drag within one list). Each says which CSS it changes. It shows as a card in the conversation.
4. **The page is restyled, never edited.** Values go into a style sheet added to the frame; a new order uses CSS `order`. "Original" takes it away again. Nothing is written to the project while tuning.
5. **"Keep this" sends the exact values to Claude as the developer's message,** with the old values, and with the selectors for Claude (folded away in the app). Claude puts them where the project defines them, and turns a new order into a change of the markup or data.
6. **What comes back is only ever a choice that was offered.** The app in the frame shares the page's address, so it could send picks too, and picks become a message to Claude. So every value is checked: a hex color, a number in range, a known option, a reordering of the same items. No free text is taken; names read off the page are cut to 40 characters and quoted. Sending needs the preview's login cookie and the same origin. Sample files must be sounds, pictures or fonts, and never from protected or secret places.
7. **The proxy does two more things (ADR 0016 point 3).** It drops `X-Frame-Options: DENY` and `frame-ancestors`, since the only frame is ours at the same address. And it corrects the backend's address inside scripts, because the phone and the Mac app reach the same dev server at different addresses. That also makes dev servers started by hand work with their backend.

## Alternatives considered
- **Controls drawn by Flutter, beside the web view:** a new kind of control would need a new app on both devices, and every change would have to cross into the page.
- **Injecting the panel into the app's own page:** the app's styles and scripts would reach the controls, and a reload would lose them.
- **Claude edits the code on every try:** slow, costs usage, and leaves half-made changes in the project.
- **Free dragging anywhere on the page:** left out on purpose. A dropped position is not a layout.

## Consequences
+ Any web app that Preview can show can be tuned, with no change to the app.
+ A dev server started by hand works on the phone with its backend; before, only one started from DevOS did.
− Google refuses sign-in inside embedded pages. The app says so and offers the browser. File pickers don't open in the phone's embedded view, and downloads aren't saved: use the browser for those.
− A page that needs a login must be logged in once inside DevOS; the browser's login isn't shared.
− A style that isn't plain CSS on an element (a canvas, a map, a chart) can't be shown live.
? Whether the controls fit depends on what Claude reads in the code. A control that finds nothing on the page says so, and "Keep this" tells Claude.
