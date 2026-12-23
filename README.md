# Dusk

Dark mode for the whole web, minus the ugly parts. Dusk is a Chrome extension that makes light pages look like they were
designed dark, not like a photo negative.

It follows your system, leaves already-dark pages alone, doesn't mess with your photos, and puts everything back when you
turn it off. No dependencies, no build step, no account, no tracking.

## What it does

- **Follows your system**, live, with no reloading. Or keep it on or off, everywhere or site by site.
- **Spares you the white flash.** Pages stay soft grey until they're ready.
- **Knows when to stay out of it.** If a page is already dark, Dusk leaves it be.
- **Keeps colours recognisable.** Blue stays blue, greys go dark, and brand buttons still look like themselves.
- **Leaves photos alone,** but rescues dark logos and icons that would otherwise disappear.
- **Handles the tricky stuff:** Google Docs and Sheets, PDFs, web components, frames and rich text editors.

## Why it's different

- **It doesn't just invert the page.** Dusk works out what each colour is for (background, text, border, shadow) and picks
  a dark version that fits.
- **It knows what's behind the text.** Text on a dark footer or a bright button stays readable, with no special rules for
  each site.
- **Your dark theme stays yours.** Copy, print or write an email with Dusk on, and dark mode colours don't tag along.
- **Off means off.** You get the original page back, including anything it changed in the meantime.
- **It minds its own business.** No server, no analytics, and as few permissions as it can get by with.
- **You can read all of it.** It's plain JavaScript and CSS, and the tests check real pixels in a real Chrome.

Curious how it works? [docs/DESIGN.md](docs/DESIGN.md) has the whole story.

## Install

You'll need Chrome 123 or later (it's tested on 159).

1. Download or clone this repo.
2. Go to `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the `extension` folder.
4. Turn off any other dark mode extension, and Chrome's force-dark flag if you use it. Two at once gets weird.

Want it on local files too, like PDFs on your disk? Open Dusk's **Details** and turn on **Allow access to file URLs**.

When you update the code, hit the reload button on Dusk's card in `chrome://extensions`.

## Using it

Click the toolbar icon and you'll find two switches:

- **Everywhere**: Auto, On or Off. **Auto** goes dark when your system does. **On** is always dark.
- **This site**: Default, On or Off. **Default** does whatever Everywhere says. Your choice covers subdomains too, and
  **Reset** undoes it.

Pages that are already dark are left alone, unless you set that site to On.

**Alt+Shift+D** turns the current site off and back on. You can change the shortcut at `chrome://extensions/shortcuts`.

## Privacy

The short version: Dusk sends nothing about you or the pages you visit to its author or anyone else. Everything happens in
your browser.

**Permissions.** It asks for `scripting`, `storage` and access to all sites, because it has to read and restyle whatever
page you open.

**What it downloads.** Sometimes a page uses a style sheet or picture from another server that Dusk can't read directly,
so it downloads it again. That server sees an extra request from your browser. These downloads:

- carry no cookies or logins, and Dusk's background worker keeps no copies;
- are only style sheets and images, up to 4 MB and 5 seconds each (if one fails, Dusk may send a `HEAD` request to find
  out why);
- can't be used by a public website to poke around your router or local network. There's one gap: a public-looking name
  that points inside your network, if you're behind a proxy or Chrome's own local network checks are off or missing.

**What it saves.** Your settings, including the names of sites you've set. If you use Chrome sync, Google syncs them with
your account. Site settings are never saved from private windows. If you turn a site off with the shortcut, Dusk remembers
its previous setting until you close the browser.

**What pages can tell.** A page can detect Dusk. Its scripts can also pick up some details of style sheets and images from
other servers that Chrome would normally hide from them. Those are always the versions fetched without your cookies.

## Known limits

Dusk won't get every page right. Here's what to expect:

- **Some text is hard to read,** mostly over busy, multicoloured backgrounds. Text over pictures can take a second or so to
  settle.
- **Big yellow or very bright areas stay bright.** That's on purpose: dark yellow is just mud.
- **Some things stay as they are:** canvas apps other than Google Docs and Sheets, SVG files opened on their own, and
  pictures of text or charts.
- **Some style sheets can't be read,** so their colours don't change. It happens with local HTML files that use separate
  CSS files, very large or slow sheets from other servers, and some intranets without https. If that would make text
  unreadable, Dusk leaves the page alone.
- **Slow servers mean a longer wait.** Some style sheets are downloaded again on every visit, so the page can stay grey a
  bit longer.
- **PDF photos get darker** in their bright parts, and PDFs embedded in a web page aren't covered.
- **Huge documents can pause** for about a fifth of a second when you paste or join paragraphs.
- **Some editors may save traces of Dusk:** its colours, if they read them off the screen, or a `data-dusk` attribute, if
  they save the whole page.
- **Chrome's own pages and the Web Store are off limits** to all extensions.

## Testing

You'll need Node 22 or later and Google Chrome. One test file also needs `openssl`.

```sh
npm install
npm test
```

The tests run your installed Chrome in the background with a temporary profile, so yours isn't touched. Set `CHROME_PATH`
to use a different one. So far they've only been run on macOS.

- `node --test test/unit.test.mjs` runs the quick checks that don't need Chrome.
- `npm run test:sites` takes before and after screenshots of public websites and saves them in `test/output/sites/`.

## Contributing

Issues and pull requests are welcome! If a page looks wrong, send its address, your Chrome version and a screenshot.

If you're sending a fix, add a test that fails without it. `DUSK_EXTENSION=<folder>` runs the tests against another copy of
the extension, so you can easily check it against the old code.

## License

[MIT](LICENSE). Use it, change it, share it.
