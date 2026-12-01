// Copyright (c) 2012-2022 John Nesky and contributing authors, distributed under the MIT license, see accompanying the LICENSE.md file.

// DuetBox: the window that creates a short link to the song (see SongLinks).

import { HTML } from "imperative-html/dist/esm/elements-strict";
import { ColorConfig } from "./ColorConfig";
import { SongDocument } from "./SongDocument";
import { Prompt } from "./Prompt";
import { createSongLink } from "./SongLinks";

const { button, div, h2, input } = HTML;

const disclaimerSeenKey: string = "duetboxSongLinkDisclaimerSeen";
const rowStyle: string = "display: flex; align-items: center; gap: 0.5em;";
const dimStyle: string = `color: ${ColorConfig.secondaryText}; font-size: 0.9em;`;

/** The last link created, reused while the song hasn't changed so reopening the window doesn't save another copy. */
let lastLink: { song: string, url: string } | null = null;

export class SongLinkPrompt implements Prompt {
	private readonly _cancelButton: HTMLButtonElement = button({ class: "cancelButton" });
	private readonly _body: HTMLDivElement = div({ style: "display: flex; flex-direction: column; gap: 0.8em; text-align: left;" });
	public readonly container: HTMLDivElement = div({ class: "prompt noSelection", style: "width: 300px; max-width: calc(100vw - 60px);" },
		h2("Song Link"),
		this._body,
		this._cancelButton,
	);
	private _closed: boolean = false;

	constructor(private readonly _doc: SongDocument) {
		this._cancelButton.addEventListener("click", this._close);
		if (window.localStorage.getItem(disclaimerSeenKey) == "true") {
			this._create();
		} else {
			const okayButton: HTMLButtonElement = button({ style: "width: 100%;" }, "Got it, create link");
			okayButton.addEventListener("click", () => {
				window.localStorage.setItem(disclaimerSeenKey, "true");
				this._create();
			});
			this._body.replaceChildren(
				div("A song link saves a copy of the song as it is right now."),
				div("If you edit the song afterwards, the link still opens the old version, so you'll need to create a new link to share your changes."),
				okayButton,
			);
			window.setTimeout(() => okayButton.focus());
		}
	}

	public cleanUp = (): void => {
		this._closed = true;
		this._cancelButton.removeEventListener("click", this._close);
	}

	private _close = (): void => {
		this._doc.undo();
	}

	private async _create(): Promise<void> {
		const song: string = this._doc.song.toBase64String();
		if (lastLink == null || lastLink.song != song) {
			this._body.replaceChildren(div({ style: dimStyle }, "Creating link…"));
			try {
				lastLink = { song: song, url: await createSongLink(song) };
			} catch (error) {
				if (this._closed) return;
				const retryButton: HTMLButtonElement = button({ style: "width: 100%;" }, "Try again");
				retryButton.addEventListener("click", () => this._create());
				this._body.replaceChildren(
					div("Couldn't create the link."),
					div({ style: dimStyle }, error instanceof Error ? error.message : String(error)),
					retryButton,
				);
				return;
			}
			if (this._closed) return;
		}
		const url: string = lastLink.url;

		const linkInput: HTMLInputElement = input({ type: "text", readonly: "", value: url, style: "flex-grow: 1; min-width: 0; text-align: left; padding: 2px 6px; font-size: 0.85em;" });
		const copyButton: HTMLButtonElement = button({ style: "flex-shrink: 0; padding: 0 1em;" }, "Copy link");
		copyButton.addEventListener("click", () => {
			linkInput.select();
			const copied = (): void => {
				copyButton.textContent = "Copied";
				window.setTimeout(() => { copyButton.textContent = "Copy link"; }, 1500);
			};
			if (navigator.clipboard != undefined) {
				navigator.clipboard.writeText(url).then(copied, () => { document.execCommand("copy"); copied(); });
			} else {
				document.execCommand("copy");
				copied();
			}
		});
		linkInput.addEventListener("focus", () => linkInput.select());

		this._body.replaceChildren(div({ style: rowStyle + " height: 2em;" }, linkInput, copyButton));
		copyButton.focus();
	}
}
