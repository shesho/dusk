# Dusk

Dusk is a Chrome extension that adds a dark mode to any website. It changes a page's colours without inverting them, so
photos and brand colours still look right.

It is free and open source. It needs no account and does not track you.

## Features

- **Automatic.** Dusk follows your system's dark mode. You can also turn it on or off for all sites or for one site.
- **No white flash.** Pages stay grey until the dark version is ready.
- **Skips dark pages.** If a site is already dark, Dusk leaves it alone.
- **Keeps photos as they are.** Only dark logos and icons that would be hard to see are changed.
- **Works on complex pages,** including Google Docs, Google Sheets, PDFs and text editors.

## Why Dusk is different

- **It does not invert colours.** Dusk chooses a dark version of each colour based on its use: background, text, border or
  shadow.
- **It keeps text readable.** Dusk checks which background the text is on, such as a dark footer or a bright button.
- **It does not affect your work.** When you copy, print or write an email, the original colours are used.
- **It is fully reversible.** When you turn it off, the original page comes back.
- **It is private.** Dusk has no server and no analytics.
- **It is easy to inspect.** The code is plain JavaScript and CSS, with no dependencies.

[docs/DESIGN.md](docs/DESIGN.md) explains how it works.

## Install

You need Chrome 123 or later.

1. Download or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder.
4. Turn off other dark mode extensions and Chrome's force-dark flag. They conflict with Dusk.

To use Dusk on local files, open its **Details** and turn on **Allow access to file URLs**.

After you update the code, click the reload button on Dusk's card in `chrome://extensions`.

## Use

Click the Dusk icon in the toolbar. There are two settings:

- **Everywhere**: Auto, On or Off. **Auto** follows your system.
- **This site**: Default, On or Off. **Default** follows the Everywhere setting. The setting also applies to subdomains.

Pages that are already dark do not change, unless you set the site to On.

Press **Alt+Shift+D** to turn the current site off or back on. You can change this shortcut at
`chrome://extensions/shortcuts`.

## Privacy

Dusk works inside your browser. It sends nothing about you or the pages you visit to its author or anyone else.

**Permissions.** Dusk needs access to all sites to change their colours. It also uses `scripting` to restyle pages and
`storage` to save your settings.

**Downloads.** Some pages use style sheets or images from other servers. If Dusk cannot read one, it downloads it again.
The server sees an extra request from your browser. These downloads:

- send no cookies or logins;
- are not kept by Dusk's background worker;
- include only style sheets and images, up to 4 MB and 5 seconds each. If one fails, Dusk may send a `HEAD` request to find
  out why;
- cannot be used by a public website to reach your private network, with one exception: a public name that points to your
  network, when you use a proxy or when Chrome's local network checks are off or missing.

**Saved data.** Dusk saves your settings and the names of the sites you set. If you use Chrome sync, Google syncs them with
your account. Site settings are not saved from private windows. If you turn a site off with the shortcut, Dusk remembers its
previous setting until you close the browser.

**What pages can detect.** A page can tell that you use Dusk. Its scripts can also learn some details of style sheets and
images from other servers, which Chrome normally hides. These are always versions downloaded without your cookies.

## Known limits

- Text on multicoloured backgrounds can be hard to read. Text over pictures can take a second or more to adjust.
- Large yellow or very bright areas stay bright on purpose.
- Canvas apps other than Google Docs and Sheets, SVG files opened directly, and images of text or charts do not change.
- Some style sheets cannot be read, so their colours do not change. This can happen with local HTML files, with large or
  slow files from other servers, and on some intranets without https. If the text would become unreadable, Dusk leaves the
  page as it is.
- Pages that use slow servers can stay grey for longer.
- Bright parts of photos in PDFs get darker. PDFs inside a web page do not change.
- In very large documents, pasting text or joining paragraphs can take about a fifth of a second longer.
- Some editors may save Dusk's colours, or its `data-dusk` attribute, with your document.
- Extensions cannot run on Chrome's own pages or in the Chrome Web Store.

## Tests

You need Node 22 or later and Google Chrome. One test file also needs `openssl`.

```sh
npm install
npm test
```

The tests open your installed Chrome in the background with a temporary profile. To use another Chrome, set `CHROME_PATH`.
The tests have only been run on macOS, with Chrome 159.

- `node --test test/unit.test.mjs` runs the tests that do not need Chrome.
- `npm run test:sites` saves screenshots of public websites, with Dusk off and on, in `test/output/sites/`.

## Contribute

Issues and pull requests are welcome. If a page looks wrong, include its address, your Chrome version and a screenshot.

If you send a fix, add a test that fails without it. To run the tests on another copy of the extension, set
`DUSK_EXTENSION=<folder>`.

## License

[MIT](LICENSE)
