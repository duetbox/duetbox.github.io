// Copyright (c) 2012-2022 John Nesky and contributing authors, distributed under the MIT license, see accompanying the LICENSE.md file.

// DuetBox: short song links. A copy of the song is saved in a Firebase Realtime Database
// under a random number, and https://duetbox.github.io/?s=<number> opens it. The database is
// used through its REST API, and its security rules (database.rules.json) only allow adding
// new songs: existing songs can't be changed, deleted, or listed.

import { SongDocument } from "./SongDocument";
import { ChangeSong } from "./changes";
import { databaseUrl } from "./Account";

const songsUrl: string = databaseUrl + "songs/";
const siteUrl: string = "https://duetbox.github.io/";
const linkParam: string = "s";
/** Seven digits, matching the rules, which reject any other key. */
const idPattern: RegExp = /^[1-9][0-9]{6}$/;
/** A taken number is retried with another one; this many failures in a row means something else is wrong. */
const maxAttempts: number = 5;

/** Saves a copy of the song and returns its short link. */
export async function createSongLink(song: string): Promise<string> {
	for (let attempt: number = 0; attempt < maxAttempts; attempt++) {
		const id: string = String(1000000 + crypto.getRandomValues(new Uint32Array(1))[0] % 9000000);
		const response: Response = await fetch(songsUrl + id + ".json", { method: "PUT", body: JSON.stringify(song) });
		if (response.ok) return siteUrl + "?" + linkParam + "=" + id;
		// The rules refuse to overwrite a song, so a number that's already taken is "permission denied".
		if (response.status != 401) throw new Error("The link server responded with " + response.status + ".");
	}
	throw new Error("The link server refused to save the song.");
}

export function getSongLinkIdFromUrl(): string | null {
	const value: string | null = new URLSearchParams(location.search).get(linkParam);
	return value != null && idPattern.test(value) ? value : null;
}

/** Replaces the open song with the one saved under a short link. */
export async function openSongLink(doc: SongDocument, id: string): Promise<void> {
	let song: unknown;
	try {
		const response: Response = await fetch(songsUrl + id + ".json");
		if (!response.ok) throw new Error("The link server responded with " + response.status + ".");
		song = await response.json();
	} catch (error) {
		window.alert("Couldn't open the song link. " + (error instanceof Error ? error.message : String(error)));
		return;
	}

	// Done with the link: reloading the page should keep any edits rather than load the song again.
	const params: URLSearchParams = new URLSearchParams(location.search);
	params.delete(linkParam);
	const search: string = params.toString();
	window.history.replaceState(window.history.state, "", location.pathname + (search ? "?" + search : "") + location.hash);

	if (typeof song != "string") {
		window.alert("This song link doesn't exist.");
		return;
	}
	doc.goBackToStart();
	doc.record(new ChangeSong(doc, song), false, true);
	// The editor only redraws after input events, and the song arrived after a download.
	doc.notifier.changed();
	doc.notifier.notifyWatchers();
}
