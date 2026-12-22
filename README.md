# Dusk

A Chrome extension that gives light web pages a dark theme that looks designed, not inverted. It follows your system's dark
setting, leaves pages that are already dark alone, keeps photos as they are, and gives every page back exactly as it was.

No dependencies, no build step, no account, no tracking. MIT licensed.

## What it does

- **Follows your system**, live and without reloading, or stays on or off for everything or for one site.
- **Avoids the white flash.** Pages are covered in soft grey until they are themed.
- **Recognises dark pages** and dark modes that sites bring themselves, and stays out of their way.
- **Keeps colours meaningful.** Hues are kept, neutrals become soft dark greys, and brand buttons and dark sections keep
  their design.
- **Treats pictures as pictures.** Photos are untouched. Dark logos and icons that would vanish are lifted, white boxes
  behind flat logos are removed or dimmed, and text over a light photo keeps its dark ink.
- **Goes beyond ordinary pages:** Google Docs and Sheets, PDFs, web components, frames and rich text editors.

## What sets it apart

- **It rewrites colours, it does not filter the page.** An inverting filter changes photos and brand colours along with the
  page. Dusk maps each colour by its role (surface, text, border, shadow) in a perceptual colour space, inside the page's own
  style sheets. The site's cascade, media queries and layers go on deciding what applies.
- **It knows what a colour lies on.** The kind of surface travels with the background through the CSS cascade, so text in a
  dark footer or on a brand panel stays right, without rules for particular sites.
- **Your dark theme does not leak into your work.** Copy, drag, print and the edits that would write colours into a document
  get the original colours. An email written with Dusk on does not arrive with dark mode colours in it.
- **Off means off.** The originals are put back, along with whatever the page's own scripts changed in the meantime. Page
  content and inline styles are never modified.
- **Privacy is built in.** Only the `scripting` and `storage` permissions, plus access to the sites it restyles. What it
  has to fetch again goes out without cookies, and its background worker keeps no copy that sites could share.
- **You can read all of it.** Plain JavaScript and CSS, with no minified code and nothing to compile.
  [docs/DESIGN.md](docs/DESIGN.md) explains the reasons, and the tests check real pixels in a real Chrome.

## Install

Dusk is loaded unpacked from this repository. It needs Chrome 123 or later (it is tested with Chrome 159) and has no build
step.

1. Download or clone this repository.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder.
4. For local files, including PDFs on your disk: open Dusk's **Details** and switch on **Allow access to file URLs**.
5. Switch off other dark mode extensions, and Chrome's force-dark flag if you use it. Two of them darkening the same page
   give wrong colours.

After updating the code, press the reload button on Dusk's card in `chrome://extensions`.

## Controls

The toolbar popup has two switches.

- **This site** (the site in the address bar and its subdomains): Default, On or Off. **Default** leaves it to
  Everywhere. If a parent site has a setting, **Reset** goes back to it or removes it.
- **Everywhere**: Auto, On or Off.

**Auto** is dark when your system is dark. It is a choice for Everywhere only: a site is On, Off, or does as Everywhere
does. **On** is dark even when your system is light. Pages that are already dark are
left alone, except on a site set to On.

**Alt+Shift+D** turns the current site off, or back on. Change the shortcut at `chrome://extensions/shortcuts`.

## How it works

- Dusk rewrites the colours in the page's style sheets in place and keeps the originals, so that turning it off restores
  them exactly. Hues are kept; neutrals become soft dark greys.
- Page content and inline styles are never modified. Colours written in the page's markup are overridden by rules in
  Dusk's own style sheets.
- Photos are not inverted. Dark logos and icons that would disappear may be lifted, and the white box behind a
  flat logo is removed or dimmed. Text over a light picture keeps its dark ink.
- Google Docs and Sheets draw on a canvas, so there Dusk maps colours as they are drawn.
- PDFs are darkened with a filter over Chrome's viewer.
- For copy, drag, print, and the edits in rich text editors that write colours into the text, the original colours are put
  back for that moment, so that dark colours do not end up in what you paste, send or print.

[docs/DESIGN.md](docs/DESIGN.md) describes the design.

## Permissions and privacy

Dusk asks for `scripting` and `storage`, and for access to all sites, since it has to restyle whatever page you open. It
reads pages' styles, structure and pictures inside your browser. It has no server, no analytics and no remote code, and
sends nothing about you or the pages you visit to its author or anyone else.

**What it fetches.** To restyle a page it sometimes requests again a style sheet or a picture that the page uses, when the
page is not allowed to read it (another origin, without CORS). For a style sheet it first tries an anonymous request from
the page; after that, and for pictures, Dusk's background worker fetches:

- without cookies or other credentials, only `text/css` or `image/*`, up to 4 MB, with a 5 second limit, and without
  keeping a copy, so that nothing is shared between sites or left over from a private window;
- never from further into your network than the page itself (a public website cannot use it to read your router or a
  server on your computer). One case is not detected: a public name that points into your network, behind a proxy or
  where Chrome's local network checks are switched off or, in older versions, missing;
- when a request fails, it may also send `HEAD` requests to find out whether that was a redirect or a proxy.

The servers concerned see these as extra requests from your browser.

**What it stores.** Your settings, in `chrome.storage.sync`: the Everywhere mode, and one entry for each site you set, with
its hostname. If Chrome sync is on, Google syncs them with your account. No site settings are saved from private windows.
Until the browser closes, it also remembers the setting a site had before the shortcut turned it off. Nothing else is stored.

**What pages can learn.** A page can tell that Dusk is there. Because Dusk puts colours from style sheets into the page
and adjusts pictures by how they look (small icons it replaces with recoloured copies), a page's scripts can also learn some
of what is in another origin's style sheets and images, which the browser would otherwise keep from them (fetched without
your cookies).

## Known limits

- A style sheet Dusk cannot read keeps its colours. This happens with local HTML files that have separate CSS files, and
  with other-origin sheets that are very large or slow. Where that would leave text unreadable, the page is left as drawn.
- Text over pictures is judged by where the text and the picture are. A fade or scrim drawn between them by another
  element may be missed, and such text can show light for a second or more before Dusk has read the picture.
- Some text on multicoloured or blended backgrounds has low contrast or is hard to read.
- Large yellow and other bright coloured surfaces stay bright on purpose.
- Canvas apps other than Google Docs and Sheets, SVG files opened on their own, and pictures of text or charts stay as
  drawn.
- In PDFs, bright parts of photos are darkened like paper. PDFs embedded inside a web page are not reached.
- In rich text editors, joining paragraphs, pasting and some other edits restore the page's colours first, which takes
  about a fifth of a second on very large pages. Scripts that read computed styles see Dusk's colours, and an editor that
  saves the whole document may save the `data-dusk` attribute Dusk sets on `<html>`.
- Where a style sheet on another server does not allow the page to read it, Dusk downloads it again on each visit. On a slow
  server the page stays covered a little longer.
- An intranet under a public-looking name keeps the colours of such style sheets unless it uses https.
- Chrome does not let extensions run on its own pages or in the Chrome Web Store.

## Testing

Needs Node 22 or later and Google Chrome.

```sh
npm install
npm test
```

The tests drive the installed Chrome, headless, with a temporary profile, against local pages. They find the installed
Chrome by themselves; `CHROME_PATH` points them at another one. One test file needs `openssl`. They have been run on macOS only.

`node --test test/unit.test.mjs` checks the colour and settings code without Chrome.

`npm run test:sites` takes screenshots of public websites with Dusk off and on into `test/output/sites/`, for looking at.

## Contributing

Issues and pull requests are welcome. For a page that looks wrong, include its address, your Chrome version and a screenshot.
A fix should come with a test that fails without it; `DUSK_EXTENSION=<folder>` runs the tests against another copy of the
extension, which makes that easy to check.

## License

[MIT](LICENSE)
