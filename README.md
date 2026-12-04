<img src="website/logo.svg" alt="" width="96" height="96" />

# DuetBox

DuetBox is a mod of [UltraBox](https://github.com/ultraabox/ultrabox_typescript) for making music with friends in real time.
UltraBox is a modification of [JummBox](https://github.com/jummbus/jummbox), which in turn is a modification of the [original BeepBox](https://beepbox.co).

Everything UltraBox does still works, and songs are regular UltraBox song URLs, so they open in UltraBox too.

## Duet rooms

1. Click **Duet**, then **Create room**.
2. Send the link (or the 8-character code) to your friends.
3. They open the link and click **Join room**.

Everyone edits the same song from their own computer or phone, and sees each other's changes as they happen.
You can see each other's mouse pointers anywhere in the editor, along with the note each person is about to place, and a colored outline shows which pattern each person is working on.

- Undo only undoes your own edits, not other people's.
- If the person who created the room leaves, someone else takes over automatically and the room keeps going.
- Leaving a room keeps the song in your editor. Joining a room replaces the song you had open; you can get it back from **File → Recover Recent Song**.

### How it works

Rooms are peer to peer. DuetBox uses [Trystero](https://github.com/dmotz/trystero) to find the other people in a room through public [Nostr](https://nostr.com) relays, then connects everyone directly with WebRTC.
Usually only the connection handshakes pass through the relays, encrypted with the room code, and the song itself goes straight between browsers.

Some networks don't allow direct connections between different networks (many mobile networks, some home routers, and most school or work networks).
When two people can't connect directly within a few seconds, DuetBox sends their messages through the same relays instead, still encrypted with the room code.
That's a little slower, and the Duet window shows "(via relay)" next to their name. If a direct connection works out later, DuetBox switches to it.

One person in the room (whoever created it, or whoever took over) holds the official copy of the song. Everyone else sends their edits there, and the merged result goes back out to everyone.
Edits are merged piece by piece: song settings, channel names, instruments, sequence cells, and individual notes. So two people can work on different things, or even on the same pattern, at the same time without losing each other's work.
Only when two people change the very same thing at once does one of the changes win.

For a faster connection on those networks, open **Connection settings** in the Duet window and add a TURN server. You can also choose your own Nostr relays there; everyone in a room needs the same relays.

## Song links

The link button next to the song name creates a short link like `https://duetbox.github.io/?s=4815162` instead of a long song URL.
The link saves a copy of the song as it is at that moment, so after editing the song you need to create a new link to share the changes (the first time you create a link, DuetBox explains this).

Songs are saved in a [Firebase Realtime Database](https://firebase.google.com/docs/database) through its REST API, under a random 7-digit number.
Nobody can change, delete, or list them; anyone can read a song by its number or add a new one.
See [Firebase setup](#firebase-setup).

## Song Hub

You never need an account to make songs, share song links, or play duets. **Log in** (above the song name) signs in with Google, after which the button shows your profile picture.
The **Song Hub** button next to it opens the hub, a full page listing all your songs; its **Editor** button (or Escape) goes back to the song.

- **Projects** are saved automatically about 2 seconds after you stop editing; next to the Song Hub button it shows *Saving…*, *Saved*, or *Not saved*.
  Loading a different song (a file, a link, a duet room) stops saving until you open a project again.
  The **Versions** menu (next to the status) saves the song as it is now as a version of the project, listed in that menu by date and time. Picking a version puts it back in the project (undo brings back what it replaced). Versions move and get deleted along with their project; copies of a project start without any.
- The "Start a new song" strip at the top of the hub starts a new project from a blank song, the song in the editor, or one of your **templates**, which live in that strip. Its **⋯** menu edits, renames, or deletes a template. The search box finds projects and templates by name.
- Each card's thumbnail shows pattern 1 of the first channel. To show a different pattern, right-click it in the track editor while the project is open, and confirm.
- The **⋯** menu on a card renames, copies, deletes, pins, downloads as a `.json` file, or turns a project into a template (or back). The profile picture in the hub's corner signs out.
- **Import .json** (or dropping `.json` song files anywhere on the hub) makes a project from each file in the folder being shown. These are the same files as *File > Export* and *File > Import*.
- **Folders** work like a file explorer: they show as tiles among the cards, and opening one shows what's inside, with a path bar (Projects › Band › Demos) and a back button above.
  **New folder** makes a folder in the one being shown, so folders can be nested. A folder's **⋯** menu renames or deletes it (with everything in it).
  Drag a card onto another card to reorder it, onto a folder tile or a part of the path bar to move it there, or onto the strip to turn it into a template. Folders can be dragged into other folders the same way.
  To rearrange folders, drop a folder near the left or right edge of another folder tile; dropping it in the middle puts it inside. In shared folders the order is shared, but each member arranges shared folders among their own folders.
- **Shared folders** (**New shared folder**, at the top level or in your own folders) are shared between several accounts. Folders made inside one are shared too.
  Its **Share…** menu item (or the **Share** button while it's open) invites people:
  - **By email**: type someone's Google account email. The invitation waits at the top of their hub until they accept or decline it.
  - **By link**: copy the folder's invite link. Anyone signed in who opens it joins the folder. **Reset link** makes a new one; people who already joined stay.

  The owner chooses whether each member (and people joining by link) **can edit** or **can view**. Viewers can open songs and copy them into their own projects, but can't change anything; songs they open show *View only* and aren't saved.
  People who can edit and open the same project in a shared folder are put in a duet together automatically, and anyone who opens it later joins in. Their edits are saved to the project as usual. Leaving that duet stops it for you until you open another project.
  Only the owner can rename the folder, remove members, or delete it for everyone; other members can **Leave**. Each member chooses which of their own folders a shared folder sits in.
  Templates and the pinned project are always your own, so moving a project into a shared folder turns it back from a template and unpins it.
- **Pinned** project: when you visit DuetBox, it opens your pinned project. Without one, it opens the hub.
  Song URLs, song links, duet invites, and reloads still open what they point to.
- Hovering over a card starts downloading its song, so it opens right away when clicked.

Your own projects and folders are stored under `users/<uid>/` in the same database, readable and writable only by you.
Shared folders are stored under `shared/<folder id>/`, readable by their members and writable by their editors; invite links are under `links/` and email invitations under `invites/`.

### Firebase setup

1. Create a Firebase project and add a Realtime Database to it.
2. Put the database URL in `databaseUrl` at the top of [Account.ts](editor/Account.ts) (it's `https://<project id>-default-rtdb.firebaseio.com/` for databases in the United States).
3. Paste [database.rules.json](database.rules.json) into the database's **Rules** tab and publish it. Publish it again whenever it changes, e.g. shared folders need the version that has `shared`, `links`, and `invites` in it.
4. For the Song Hub: under **Authentication → Sign-in method**, enable **Google**, and under **Authentication → Settings → Authorized domains**, add `duetbox.github.io` (and `localhost` for testing).
   Then register a web app in **Project settings** and copy its `apiKey`, `authDomain`, and `projectId` into `firebaseConfig` in [Account.ts](editor/Account.ts).
   The Firebase sign-in library is downloaded only when someone opens the hub or was signed in before.

## Compiling

The code is written in [TypeScript](https://www.typescriptlang.org/), which requires
[node & npm](https://www.npmjs.com/get-npm), so install those first. Then to build
this project, open a command line ([Git Bash](https://gitforwindows.org/)) and run:

```
git clone https://github.com/shrimpsooup2/duetbox
cd duetbox
npm install
npm run build
```

Then open `website/index.html` (served from a local web server, e.g. `npx serve website`, because WebRTC and the Web Crypto API need `http://localhost` or HTTPS).

Like JummBox and UltraBox, DuetBox uses the [select2](https://select2.org) library for some menus, which depends on [jQuery](https://jquery.com).
If they aren't picked up automatically, install them with:

```
npm install select2
npm install @types/select2
npm install @types/jquery
```

### Vendored dependencies

Trystero and [noble-secp256k1](https://github.com/paulmillr/noble-secp256k1) (which Trystero's Nostr support needs) are copied into [vendor/](vendor) rather than installed from npm.
They're compiled together with the editor by the normal build, so nothing extra is needed. To update them, change the versions at the top of
[scripts/vendor_trystero.sh](scripts/vendor_trystero.sh) and run it.

## Publishing the website

The [Deploy website to GitHub Pages](.github/workflows/deploy_pages.yml) workflow builds the site and publishes the
[website/](website) folder every time `main` changes. To use it, open the repository's **Settings → Pages** and set
**Source** to **GitHub Actions**.

GitHub Pages serves a repository named `<owner>.github.io` at the root of `https://<owner>.github.io/`, and any other
repository at `https://<owner>.github.io/<repository name>/`. Songs don't need anything special: like in UltraBox, the
song comes after a `#` (`https://duetbox.github.io/#u5N...`) and is read by the page itself, and invite links look like
`https://duetbox.github.io/?duet=ABCD-EFGH`.

## Code

The code is divided into several folders, like in BeepBox.

The [synth/](synth) folder has just the code you need to be able to play songs out loud, and you could use this code in your own projects, like a web
game. After compiling the synth code, open website/synth_example.html to see a demo using it. To rebuild just the synth code, run:

```
npm run build-synth
```

The [editor/](editor) folder has additional code to display the online song
editor interface. After compiling the editor code, open website/index.html to
see the editor interface. To rebuild just the editor code, run:

```
npm run build-editor
```

The duet feature lives in these editor files:

- [DuetSession.ts](editor/DuetSession.ts): keeps the song in sync between everyone in a room.
- [DuetMerge.ts](editor/DuetMerge.ts): combines edits that two people made to the same song at the same time.
- [DuetNetwork.ts](editor/DuetNetwork.ts): room codes, invite links, and the Trystero connection.
- [DuetRelay.ts](editor/DuetRelay.ts): carries messages through the relays for people who can't connect directly.
- [DuetPrompt.ts](editor/DuetPrompt.ts): the Duet window.
- [DuetPointers.ts](editor/DuetPointers.ts): draws other people's mouse pointers.

Song links live in [SongLinks.ts](editor/SongLinks.ts) (saving and opening songs) and [SongLinkPrompt.ts](editor/SongLinkPrompt.ts) (the Song Link window).

The Song Hub is split into [Account.ts](editor/Account.ts) (Firebase settings and Google sign-in), [Projects.ts](editor/Projects.ts) (projects, folders, templates, and pins in the database, plus the pattern thumbnails),
[ProjectSession.ts](editor/ProjectSession.ts) (autosaving the open project), and [HubPrompt.ts](editor/HubPrompt.ts) (the hub page).

The [player/](player) folder has a miniature song player interface for embedding
on other sites. To rebuild just the player code, run:

```
npm run build-player
```

The [website/](website) folder contains index.html files to view the interfaces.
The build process outputs JavaScript files into this folder.

## Dependencies

Most of the dependencies are listed in [package.json](package.json), although
UltraBox, and so DuetBox, also has an indirect, optional dependency on
[lamejs](https://www.npmjs.com/package/lamejs) via
[jsdelivr](https://www.jsdelivr.com/) for exporting .mp3 files. If the user
attempts to export an .mp3 file, the editor will direct the browser to download
that dependency on demand.

## Offline version

If you'd like to build the offline version, enter the following into the command line of your choice:
```
npm run build-offline
```

After building, you can then enter the following to run it for testing purposes:
```
npm run start
```

And to package, run (do ```npm run package-host``` for your host platform; you may need to run git bash as an administrator for non-host platforms):
```
npm run package
```

## Credits

DuetBox is built on [UltraBox](https://github.com/ultraabox/ultrabox_typescript), first envisioned by Neptendo and made possible by its contributors,
which builds on [JummBox](https://github.com/jummbus/jummbox) and [BeepBox](https://beepbox.co) by [John Nesky](http://www.johnnesky.com/).
If you ever feel so inclined, please support the original creator of BeepBox via
[PayPal](https://www.paypal.com/cgi-bin/webscr?cmd=_donations&business=QZJTX9GRYEV9N&currency_code=USD)!

Networking is powered by [Trystero](https://github.com/dmotz/trystero) by Dan Motzenbecker. All of these projects, and DuetBox, are available under the MIT license.
