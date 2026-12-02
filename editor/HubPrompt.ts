// Copyright (c) 2012-2022 John Nesky and contributing authors, distributed under the MIT license, see accompanying the LICENSE.md file.

// DuetBox: the song hub, where signed-in people keep their projects and templates (see Projects).
// It's a page of its own that covers the editor, opened like a prompt so the browser's back
// button and Escape return to the song.

import { HTML, SVG } from "imperative-html/dist/esm/elements-strict";
import { Config, DictionaryArray } from "../synth/SynthConfig";
import { Song } from "../synth/synth";
import { ColorConfig, ChannelColors } from "./ColorConfig";
import { SongDocument } from "./SongDocument";
import { Prompt } from "./Prompt";
import { setDefaultInstruments } from "./changes";
import { AccountUser, getSignedInUser, prepareSignIn, signIn, signOut, wasSignedIn } from "./Account";
import { FolderInfo, HubData, ProjectInfo, ThumbnailSource, copyProject, createProject, defaultThumbnailSource, describeThumbnail, loadHub, loadProjectSong, newId, renameProject, updateHub } from "./Projects";
import { ProjectSession } from "./ProjectSession";
import { save } from "./ExportPrompt";

const { button, div, img, input, option, p, select, span } = HTML;

/** The section listing projects that aren't in a folder. */
const looseSection: string = "";
/** The section of templates, which are shown in the "Start a new song" strip rather than a tab. Folder ids are letters and digits, so they can't be this. */
const templatesSection: string = "*templates";
/** Song titles are limited to this many characters, see ChangeSongTitle. */
const maxTitleLength: number = 30;
const maxFolderNameLength: number = 40;

type Dragged = { kind: "project", project: ProjectInfo } | { kind: "folder", folder: FolderInfo };

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function byOrder(a: { order: number }, b: { order: number }): number {
	return a.order - b.order;
}

/** Channel colors by the kind of channel a thumbnail shows, see describeThumbnail. */
const thumbnailPalettes: Record<string, DictionaryArray<ChannelColors>> = {
	p: ColorConfig.pitchChannels,
	n: ColorConfig.noiseChannels,
	m: ColorConfig.modChannels,
};

/** Draws a pattern described by describeThumbnail, like the pattern editor shows it. */
function drawThumbnail(thumbnail: string): SVGSVGElement {
	const [channel, lengthText, segmentText] = thumbnail.split(":");
	// Projects saved before thumbnails showed patterns have none yet; show an empty bar.
	const length: number = Number(lengthText) || Config.partsPerBeat * 8;
	const segments: number[][] = segmentText == undefined || segmentText == "" ? [] : segmentText.split(";").map((segment: string) => segment.split(",").map(Number));
	let lowest: number = segments.length == 0 ? 0 : Infinity;
	let highest: number = segments.length == 0 ? 12 : -Infinity;
	for (const [, , from, to] of segments) {
		lowest = Math.min(lowest, from, to);
		highest = Math.max(highest, from, to);
	}
	// Leave room around the notes, and don't zoom in on a few pitches too much.
	const padding: number = Math.max(2, (12 - (highest - lowest)) / 2);
	const top: number = highest + 1 + padding;
	const height: number = top - lowest + padding;
	const drawing: SVGSVGElement = SVG.svg({ class: "hubThumbnail", viewBox: "0 0 " + length + " " + height, preserveAspectRatio: "none" });
	for (let beat: number = Config.partsPerBeat; beat < length; beat += Config.partsPerBeat) {
		drawing.appendChild(SVG.line({ x1: beat, x2: beat, y1: 0, y2: height, stroke: ColorConfig.uiWidgetBackground, "stroke-width": 1, "vector-effect": "non-scaling-stroke" }));
	}
	const palette: DictionaryArray<ChannelColors> = thumbnailPalettes[channel.charAt(0)] ?? ColorConfig.pitchChannels;
	const colors: ChannelColors = palette[(Number(channel.slice(1)) || 0) % palette.length];
	for (const [start, end, from, to] of segments) {
		// Each pitch is a row one unit tall; notes leave a little space between rows.
		const points: string = start + "," + (top - from - 0.9) + " " + end + "," + (top - to - 0.9) + " " + end + "," + (top - to - 0.1) + " " + start + "," + (top - from - 0.1);
		drawing.appendChild(SVG.polygon({ points, fill: colors.primaryNote, stroke: ColorConfig.editorBackground, "stroke-width": 1, "vector-effect": "non-scaling-stroke" }));
	}
	return drawing;
}

/** The account's Google picture, or its first letter when there's no picture or it doesn't load. */
export function drawAccountPicture(user: AccountUser): HTMLElement {
	const name: string = user.displayName ?? user.email ?? "?";
	const initial: HTMLSpanElement = span({ class: "accountPicture" }, name.charAt(0).toUpperCase());
	if (user.photoURL == null) return initial;
	// Google's picture server refuses requests that say which site they came from.
	const picture: HTMLImageElement = img({ class: "accountPicture", src: user.photoURL, alt: "", referrerpolicy: "no-referrer" });
	picture.addEventListener("error", () => picture.replaceWith(initial));
	return picture;
}

export class HubPrompt implements Prompt {
	private readonly _backButton: HTMLButtonElement = button({ class: "hubBackButton", title: "Back to the song (Esc)" },
		SVG.svg({ width: "18", height: "18", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2.5", "stroke-linecap": "round", "stroke-linejoin": "round" },
			SVG.path({ d: "M19 12H5M12 19l-7-7 7-7" }),
		),
		span("Editor"),
	);
	private readonly _search: HTMLInputElement = input({ type: "search", class: "hubSearch", placeholder: "Search your songs", hidden: true });
	private readonly _fileInput: HTMLInputElement = input({ type: "file", accept: ".json,application/json", multiple: true, hidden: true });
	private readonly _account: HTMLDivElement = div({ class: "hubAccount" });
	private readonly _body: HTMLDivElement = div({ class: "hubBody" });
	public readonly container: HTMLDivElement = div({ class: "hubPage noSelection" },
		div({ class: "hubTopBar" }, this._backButton, div({ class: "hubLogo" }, "Song Hub"), this._search, this._account),
		this._body,
	);
	private _closed: boolean = false;
	private _user: AccountUser | null = null;
	private _data: HubData | null = null;
	private _section: string = looseSection;
	private _dragged: Dragged | null = null;
	/** Shown under the projects until the next action, e.g. when saving a change failed. */
	private _error: string = "";
	/** Songs downloaded since the pointer went over their cards, by project id, so they open sooner when clicked. */
	private readonly _songLoads: Record<string, Promise<string>> = {};

	constructor(private readonly _doc: SongDocument, private readonly _session: ProjectSession) {
		this._backButton.addEventListener("click", this._close);
		this._search.addEventListener("input", this._render);
		this._search.addEventListener("keydown", this._whenSearchKeyPressed);
		this._fileInput.addEventListener("change", this._whenFilesChosen);
		this.container.addEventListener("click", this._closeAccountMenu);
		this.container.addEventListener("dragover", this._whenFilesDraggedOver);
		this.container.addEventListener("dragleave", this._whenFilesDragLeft);
		this.container.addEventListener("drop", this._whenFilesDropped);
		this._start();
	}

	public cleanUp = (): void => {
		this._closed = true;
		this._backButton.removeEventListener("click", this._close);
		this._search.removeEventListener("input", this._render);
		this._search.removeEventListener("keydown", this._whenSearchKeyPressed);
		this._fileInput.removeEventListener("change", this._whenFilesChosen);
		this.container.removeEventListener("click", this._closeAccountMenu);
		this.container.removeEventListener("dragover", this._whenFilesDraggedOver);
		this.container.removeEventListener("dragleave", this._whenFilesDragLeft);
		this.container.removeEventListener("drop", this._whenFilesDropped);
	}

	private _close = (): void => {
		this._doc.undo();
	}

	private _whenSearchKeyPressed = (event: KeyboardEvent): void => {
		// Escape clears the search first, and closes the hub once it's empty.
		if (event.key == "Escape" && this._search.value == "") return;
		event.stopPropagation();
		if (event.key == "Escape") {
			this._search.value = "";
			this._render();
		}
	}

	private _closeAccountMenu = (event: Event): void => {
		if (event.target instanceof Node && this._account.contains(event.target)) return;
		this._account.classList.remove("open");
	}

	private async _start(): Promise<void> {
		let user: AccountUser | null = this._session.user;
		if (user == null && wasSignedIn()) {
			this._showMessage("Signing in…");
			try {
				user = await getSignedInUser();
			} catch (error) {
				console.error(error);
			}
			if (this._closed) return;
			this._session.setUser(user);
		}
		if (user == null) {
			this._showSignIn("");
		} else {
			this._load(user);
		}
	}

	private _showMessage(message: string): void {
		this._search.hidden = true;
		this._account.replaceChildren();
		this._body.replaceChildren(p({ class: "hubMessage" }, message));
	}

	private _showSignIn(error: string): void {
		prepareSignIn();
		const signInButton: HTMLButtonElement = button({ class: "hubSignInButton" }, "Sign in with Google");
		signInButton.addEventListener("click", async () => {
			signInButton.disabled = true;
			let user: AccountUser;
			try {
				user = await signIn();
			} catch (error) {
				if (!this._closed) this._showSignIn(describeError(error));
				return;
			}
			if (this._closed) return;
			this._session.setUser(user);
			this._load(user);
		});
		this._search.hidden = true;
		this._account.replaceChildren();
		this._body.replaceChildren(div({ class: "hubSignIn" },
			p("Sign in to keep your songs in one place. The hub saves your projects as you edit them, sorts them into folders, keeps templates to start new songs from, and can open a pinned project whenever you visit DuetBox."),
			p({ class: "hubDim" }, "You don't need an account to make songs, share song links, or play duets."),
			signInButton,
			error == "" ? "" : p({ class: "hubError" }, error),
		));
		signInButton.focus();
	}

	private async _load(user: AccountUser): Promise<void> {
		this._user = user;
		if (this._data == null) this._showMessage("Loading your songs…");
		try {
			this._data = await loadHub(user);
		} catch (error) {
			if (this._closed) return;
			const retryButton: HTMLButtonElement = button({ class: "hubSignInButton" }, "Try again");
			retryButton.addEventListener("click", () => this._load(user));
			this._body.replaceChildren(p({ class: "hubError" }, "Couldn't load your songs: " + describeError(error)), retryButton);
			return;
		}
		if (this._closed) return;
		if (this._section != looseSection && !this._data.folders.some((folder: FolderInfo) => folder.id == this._section)) {
			this._section = looseSection;
		}
		this._render();
	}

	/** Reports a failed change and shows what's actually saved. */
	private _fail(error: unknown): void {
		console.error(error);
		if (this._closed) return;
		this._error = "That didn't work: " + describeError(error);
		this._load(this._user!);
	}

	/** Shows a change that was already made to the hub data, and saves it. */
	private async _save(updates: Record<string, unknown>): Promise<void> {
		this._render();
		try {
			await updateHub(this._user!, updates);
		} catch (error) {
			this._fail(error);
		}
	}

	private _sectionOf(project: ProjectInfo): string {
		if (project.template) return templatesSection;
		// A folder deleted on another device leaves its projects at the top level.
		return this._data!.folders.some((folder: FolderInfo) => folder.id == project.folder) ? project.folder : looseSection;
	}

	private _projectsIn(section: string): ProjectInfo[] {
		return this._data!.projects
			.filter((project: ProjectInfo) => this._sectionOf(project) == section)
			.sort((a: ProjectInfo, b: ProjectInfo) => a.order - b.order || b.updated - a.updated);
	}

	/** Moves a project into a section, after the projects already there. */
	private _moveToSection(project: ProjectInfo, section: string): Promise<void> {
		const others: ProjectInfo[] = this._projectsIn(section);
		project.template = section == templatesSection;
		project.folder = project.template ? "" : section;
		project.order = others.length == 0 ? 0 : others[others.length - 1].order + 1;
		const path: string = "projects/" + project.id + "/";
		return this._save({ [path + "template"]: project.template, [path + "folder"]: project.folder, [path + "order"]: project.order });
	}

	/** Gives the projects in a list consecutive orders, returning the changes to save. */
	private _renumber(projects: ProjectInfo[]): Record<string, unknown> {
		const updates: Record<string, unknown> = {};
		projects.forEach((project: ProjectInfo, order: number) => {
			if (project.order == order) return;
			project.order = order;
			updates["projects/" + project.id + "/order"] = order;
		});
		return updates;
	}

	private _render = (): void => {
		const data: HubData = this._data!;
		this._renderAccount(this._user!);
		this._search.hidden = false;
		const query: string = this._search.value.trim().toLowerCase();

		const sidebar: HTMLDivElement = div({ class: "hubSidebar" }, this._sectionTab(looseSection, "Projects", null));
		for (const folder of data.folders.slice().sort(byOrder)) {
			sidebar.appendChild(this._sectionTab(folder.id, folder.name, folder));
		}
		const newFolderButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "+ New folder");
		newFolderButton.addEventListener("click", this._createFolder);
		sidebar.appendChild(newFolderButton);

		// Searching looks through every section, most recently edited first.
		const projects: ProjectInfo[] = query == ""
			? this._projectsIn(this._section)
			: data.projects.filter((project: ProjectInfo) => project.title.toLowerCase().includes(query)).sort((a: ProjectInfo, b: ProjectInfo) => b.updated - a.updated);
		const grid: HTMLDivElement = div({ class: "hubGrid" });
		for (const project of projects) grid.appendChild(this._card(project, query == ""));
		if (projects.length == 0) {
			grid.appendChild(p({ class: "hubDim hubEmpty" }, query != "" ? "No songs match your search."
				: "Nothing here yet. Start a song above, or drag one here from another section."));
		}

		this._body.replaceChildren(
			query == "" ? this._startBand() : "",
			div({ class: "hubMain" }, sidebar, div({ class: "hubContent" }, this._toolbar(query != ""), grid)),
			this._error == "" ? "" : p({ class: "hubError" }, this._error),
		);
		this._error = "";
	}

	private _renderAccount(user: AccountUser): void {
		const name: string = user.displayName ?? user.email ?? "you";
		const pictureButton: HTMLButtonElement = button({ class: "hubAccountButton", title: name }, drawAccountPicture(user));
		pictureButton.addEventListener("click", () => this._account.classList.toggle("open"));
		const signOutButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "Sign out");
		signOutButton.addEventListener("click", this._signOut);
		this._account.replaceChildren(pictureButton, div({ class: "hubAccountMenu" },
			drawAccountPicture(user),
			div({ class: "hubAccountName" }, name),
			user.email == null || user.email == name ? "" : div({ class: "hubDim hubAccountName" }, user.email),
			signOutButton,
		));
	}

	/** The ways to start a song: blank, a copy of the song in the editor, or one of the templates, which are only shown here. */
	private _startBand(): HTMLDivElement {
		const folder: FolderInfo | undefined = this._data!.folders.find((folder: FolderInfo) => folder.id == this._section);
		const currentSource: ThumbnailSource = this._session.active ? this._session.thumbnailSource : defaultThumbnailSource;
		const tiles: HTMLDivElement = div({ class: "hubStartTiles" },
			this._startTile("blank", "Blank song", div({ class: "hubBlankPreview" }, "+")),
			this._startTile("current", "Song in the editor", drawThumbnail(describeThumbnail(this._doc.song, currentSource))),
		);
		const templates: ProjectInfo[] = this._projectsIn(templatesSection);
		for (const template of templates) tiles.appendChild(this._templateTile(template));
		if (templates.length == 0) {
			tiles.appendChild(p({ class: "hubDim hubStartHint" }, "To start songs from a template, choose \"Turn into template\" in a song's ⋯ menu, or drag the song here."));
		}
		const band: HTMLDivElement = div({ class: "hubStart" },
			div({ class: "hubStartHeading" },
				span("Start a new song"),
				folder == undefined ? "" : span({ class: "hubDim" }, "in " + folder.name),
			),
			tiles,
		);
		// Dropping a song anywhere in the band turns it into a template, after the others.
		band.addEventListener("dragover", (event: DragEvent) => {
			const dragged: Dragged | null = this._dragged;
			if (dragged == null || dragged.kind != "project" || dragged.project.template) return;
			event.preventDefault();
			band.classList.add("dropTarget");
		});
		band.addEventListener("dragleave", (event: DragEvent) => {
			if (!band.contains(event.relatedTarget as Node | null)) band.classList.remove("dropTarget");
		});
		band.addEventListener("drop", (event: DragEvent) => {
			event.preventDefault();
			band.classList.remove("dropTarget");
			const dragged: Dragged | null = this._dragged;
			this._dragged = null;
			// A template tile underneath already handled it.
			if (dragged == null || dragged.kind != "project" || dragged.project.template) return;
			this._error = "";
			this._moveToSection(dragged.project, templatesSection);
		});
		return band;
	}

	private _startTile(choice: string, label: string, preview: Element): HTMLButtonElement {
		const tile: HTMLButtonElement = button({ class: "hubStartTile", title: label }, div({ class: "hubPreview" }, preview), span({ class: "hubStartLabel" }, label));
		tile.addEventListener("click", () => this._createProject(choice));
		return tile;
	}

	/** Clicking a template starts a song from it; its menu edits it. */
	private _templateTile(template: ProjectInfo): HTMLDivElement {
		const label: HTMLSpanElement = span({ class: "hubStartLabel" }, template.title);
		const tile: HTMLDivElement = div({ class: "hubStartTile", draggable: "true", title: "New song from " + template.title },
			div({ class: "hubPreview" }, drawThumbnail(template.thumbnail)),
			div({ class: "hubStartRow" }, label, this._projectMenu(template, label)),
		);
		tile.addEventListener("click", () => this._createProject(template.id));
		this._makeDraggable(tile, template);
		return tile;
	}

	private _toolbar(searching: boolean): HTMLDivElement {
		const data: HubData = this._data!;
		const folder: FolderInfo | undefined = searching ? undefined : data.folders.find((folder: FolderInfo) => folder.id == this._section);
		const name: string = searching ? "Search results" : folder != undefined ? folder.name : "Projects";
		const heading: HTMLSpanElement = span({ class: "hubSectionName" }, name);
		const toolbar: HTMLDivElement = div({ class: "hubToolbar" }, heading);
		if (!searching) {
			const importButton: HTMLButtonElement = button({ class: "hubSmallButton", title: "Or drop .json files anywhere on the hub" }, "Import .json");
			importButton.addEventListener("click", () => this._fileInput.click());
			toolbar.append(importButton, this._fileInput);
		}
		if (folder != undefined) {
			const renameButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "Rename");
			const deleteButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "Delete folder");
			renameButton.addEventListener("click", () => this._renameFolder(folder, heading));
			deleteButton.addEventListener("click", () => this._deleteFolder(folder));
			toolbar.append(renameButton, deleteButton);
		}
		return toolbar;
	}

	private _sectionTab(section: string, name: string, folder: FolderInfo | null): HTMLButtonElement {
		const count: number = this._projectsIn(section).length;
		const tab: HTMLButtonElement = button({ class: "hubTab" + (section == this._section && this._search.value.trim() == "" ? " selected" : ""), title: name },
			span({ class: "hubTabName" }, name),
			span({ class: "hubDim" }, String(count)),
		);
		tab.addEventListener("click", () => {
			this._section = section;
			this._search.value = "";
			this._render();
		});
		if (folder != null) {
			tab.draggable = true;
			tab.addEventListener("dragstart", (event: DragEvent) => {
				this._dragged = { kind: "folder", folder };
				event.dataTransfer!.effectAllowed = "move";
				event.dataTransfer!.setData("text/plain", folder.name);
			});
			tab.addEventListener("dragend", this._whenDragEnded);
		}
		tab.addEventListener("dragover", (event: DragEvent) => {
			const dragged: Dragged | null = this._dragged;
			if (dragged == null) return;
			if (dragged.kind == "project" && this._sectionOf(dragged.project) == section) return;
			// Folders can only be reordered among folders.
			if (dragged.kind == "folder" && (folder == null || dragged.folder == folder)) return;
			event.preventDefault();
			tab.classList.add("dropTarget");
		});
		tab.addEventListener("dragleave", () => tab.classList.remove("dropTarget"));
		tab.addEventListener("drop", (event: DragEvent) => {
			event.preventDefault();
			const dragged: Dragged | null = this._dragged;
			this._dragged = null;
			if (dragged == null) return;
			if (dragged.kind == "project") {
				this._error = "";
				this._moveToSection(dragged.project, section);
			} else if (folder != null) {
				this._moveFolderBefore(dragged.folder, folder);
			}
		});
		return tab;
	}

	private _whenDragEnded = (): void => {
		this._dragged = null;
		for (const element of Array.from(this._body.querySelectorAll(".dropTarget, .dropBefore, .dropAfter"))) {
			element.classList.remove("dropTarget", "dropBefore", "dropAfter");
		}
	}

	/** Cards in search results can't be dragged, since they aren't shown in their section's order. */
	private _card(project: ProjectInfo, draggable: boolean): HTMLDivElement {
		const data: HubData = this._data!;
		const isOpen: boolean = this._session.active && this._session.projectId == project.id;
		const isPinned: boolean = data.pinned == project.id;
		const title: HTMLDivElement = div({ class: "hubCardTitle", title: project.title }, project.title);
		const badges: HTMLSpanElement = span({ class: "hubBadges" });
		if (project.template) badges.appendChild(span({ class: "hubBadge" }, "Template"));
		if (isOpen) badges.appendChild(span({ class: "hubBadge" }, "Open"));
		if (isPinned) badges.appendChild(span({ class: "hubBadge" }, "Pinned"));
		const card: HTMLDivElement = div({ class: "hubCard" + (isOpen ? " open" : ""), draggable: String(draggable), title: "Open " + project.title },
			div({ class: "hubPreview" }, drawThumbnail(project.thumbnail)),
			div({ class: "hubCardRow" }, title, this._projectMenu(project, title)),
			div({ class: "hubCardRow hubDim" }, span("Edited " + new Date(project.updated).toLocaleDateString()), badges),
		);
		card.addEventListener("click", () => this._openProject(project));
		if (!isOpen) card.addEventListener("pointerenter", () => this._loadSong(project));
		if (draggable) this._makeDraggable(card, project);
		return card;
	}

	/** The ⋯ menu of a project or template. `title` is where its name is shown, for renaming. */
	private _projectMenu(project: ProjectInfo, title: HTMLElement): HTMLDivElement {
		const isOpen: boolean = this._session.active && this._session.projectId == project.id;
		const menu: HTMLSelectElement = select({ title: "More" },
			option({ selected: true, disabled: true, hidden: false }, "⋯"),
			project.template ? option({ value: "use" }, "New song from this") : "",
			project.template ? option({ value: "open" }, isOpen ? "Back to editing it" : "Edit template") : "",
			// The open project's title is in the editor, and gets saved from there.
			isOpen ? option({ disabled: true }, "Rename it in the title box") : option({ value: "rename" }, "Rename"),
			option({ value: "copy" }, "Make a copy"),
			option({ value: "pin" }, this._data!.pinned == project.id ? "Unpin" : "Pin (open on visit)"),
			option({ value: "template" }, project.template ? "Turn into project" : "Turn into template"),
			option({ value: "download" }, "Download .json"),
			option({ value: "delete" }, "Delete"),
		);
		menu.addEventListener("click", (event: Event) => event.stopPropagation());
		menu.addEventListener("change", () => {
			const action: string = menu.value;
			menu.selectedIndex = 0;
			this._error = "";
			switch (action) {
				case "use": this._createProject(project.id); break;
				case "open": this._openProject(project); break;
				case "rename": this._renameProject(project, title); break;
				case "copy": this._copyProject(project); break;
				case "pin": this._togglePin(project); break;
				case "template": this._moveToSection(project, project.template ? looseSection : templatesSection); break;
				case "download": this._downloadProject(project); break;
				case "delete": this._deleteProject(project); break;
			}
		});
		return div({ class: "selectContainer menu hubCardMenu" }, menu);
	}

	/** Lets a card or template tile be dragged to reorder it, or dropped on to put something next to it. */
	private _makeDraggable(element: HTMLElement, project: ProjectInfo): void {
		element.addEventListener("dragstart", (event: DragEvent) => {
			this._dragged = { kind: "project", project };
			event.dataTransfer!.effectAllowed = "move";
			event.dataTransfer!.setData("text/plain", project.title);
			element.classList.add("dragging");
		});
		element.addEventListener("dragend", () => {
			element.classList.remove("dragging");
			this._whenDragEnded();
		});
		element.addEventListener("dragover", (event: DragEvent) => {
			const dragged: Dragged | null = this._dragged;
			if (dragged == null || dragged.kind != "project" || dragged.project == project) return;
			event.preventDefault();
			const after: boolean = this._dropsAfter(element, event);
			element.classList.toggle("dropBefore", !after);
			element.classList.toggle("dropAfter", after);
		});
		element.addEventListener("dragleave", () => element.classList.remove("dropBefore", "dropAfter"));
		element.addEventListener("drop", (event: DragEvent) => {
			event.preventDefault();
			const dragged: Dragged | null = this._dragged;
			this._dragged = null;
			if (dragged == null || dragged.kind != "project" || dragged.project == project) return;
			this._error = "";
			this._moveProjectNextTo(dragged.project, project, this._dropsAfter(element, event));
		});
	}

	/** Whether something dropped at the event's position goes after the card rather than before it. */
	private _dropsAfter(card: HTMLElement, event: DragEvent): boolean {
		const rect: DOMRect = card.getBoundingClientRect();
		return event.clientX > rect.left + rect.width / 2;
	}

	private _moveProjectNextTo(moved: ProjectInfo, target: ProjectInfo, after: boolean): void {
		const section: string = this._sectionOf(target);
		const path: string = "projects/" + moved.id + "/";
		const updates: Record<string, unknown> = {};
		if (this._sectionOf(moved) != section) {
			moved.template = target.template;
			moved.folder = moved.template ? looseSection : section;
			updates[path + "template"] = moved.template;
			updates[path + "folder"] = moved.folder;
		}
		const projects: ProjectInfo[] = this._projectsIn(section).filter((project: ProjectInfo) => project != moved);
		projects.splice(projects.indexOf(target) + (after ? 1 : 0), 0, moved);
		this._save({ ...updates, ...this._renumber(projects) });
	}

	private _moveFolderBefore(moved: FolderInfo, target: FolderInfo): void {
		const folders: FolderInfo[] = this._data!.folders.slice().sort(byOrder).filter((folder: FolderInfo) => folder != moved);
		folders.splice(folders.indexOf(target), 0, moved);
		const updates: Record<string, unknown> = {};
		folders.forEach((folder: FolderInfo, order: number) => {
			if (folder.order == order) return;
			folder.order = order;
			updates["folders/" + folder.id + "/order"] = order;
		});
		this._save(updates);
	}

	/** Replaces `element` with a text box to change a name. */
	private _editName(element: HTMLElement, value: string, maxLength: number, card: HTMLElement | null, done: (name: string) => void): void {
		const box: HTMLInputElement = input({ type: "text", class: "hubNameInput", value, maxlength: String(maxLength) });
		// Otherwise selecting text would drag the card.
		if (card != null) card.draggable = false;
		element.replaceWith(box);
		box.focus();
		box.select();
		let finished: boolean = false;
		const finish = (save: boolean): void => {
			if (finished) return;
			finished = true;
			const name: string = box.value.trim();
			if (save && name != "" && name != value) {
				done(name);
			} else {
				this._render();
			}
		};
		// Keep typing from reaching the editor's shortcuts, and Escape from closing the hub.
		box.addEventListener("keydown", (event: KeyboardEvent) => {
			event.stopPropagation();
			if (event.key == "Enter") finish(true);
			if (event.key == "Escape") finish(false);
		});
		box.addEventListener("click", (event: Event) => event.stopPropagation());
		box.addEventListener("blur", () => finish(true));
	}

	private _renameProject(project: ProjectInfo, title: HTMLElement): void {
		this._editName(title, project.title, maxTitleLength, title.closest<HTMLElement>("[draggable]"), async (name: string) => {
			project.title = name;
			this._render();
			try {
				await renameProject(this._user!, project, name);
				// The title is saved inside the song.
				delete this._songLoads[project.id];
			} catch (error) {
				this._fail(error);
			}
		});
	}

	private async _copyProject(project: ProjectInfo): Promise<void> {
		const user: AccountUser = this._user!;
		const section: string = this._sectionOf(project);
		try {
			// Include the latest edits if it's open.
			if (this._session.projectId == project.id) await this._session.flush();
			const copy: ProjectInfo = await copyProject(user, project, (project.title + " copy").slice(0, maxTitleLength), project.folder, project.order, project.template);
			if (this._closed) return;
			const projects: ProjectInfo[] = this._projectsIn(section);
			projects.splice(projects.indexOf(project) + 1, 0, copy);
			this._data!.projects.push(copy);
			await this._save(this._renumber(projects));
		} catch (error) {
			this._fail(error);
		}
	}

	private _togglePin(project: ProjectInfo): void {
		const data: HubData = this._data!;
		data.pinned = data.pinned == project.id ? null : project.id;
		this._save({ pinned: data.pinned });
	}

	private async _deleteProject(project: ProjectInfo): Promise<void> {
		if (!window.confirm("Delete \"" + project.title + "\"? This can't be undone.")) return;
		const data: HubData = this._data!;
		const updates: Record<string, unknown> = { ["projects/" + project.id]: null, ["songs/" + project.id]: null };
		if (data.pinned == project.id) {
			data.pinned = null;
			updates.pinned = null;
		}
		// The song stays in the editor, but edits to it aren't saved anymore.
		if (this._session.projectId == project.id) this._session.close();
		data.projects = data.projects.filter((other: ProjectInfo) => other != project);
		this._save(updates);
	}

	/** Saves a project's song as a .json file, like File > Export does. */
	private async _downloadProject(project: ProjectInfo): Promise<void> {
		try {
			// The open project's latest edits are in the editor, maybe not saved yet.
			const song: Song = this._session.active && this._session.projectId == project.id ? this._doc.song : new Song(await this._loadSong(project));
			save(new Blob([JSON.stringify(song.toJsonObject(), null, "\t")], { type: "application/json" }), project.title + ".json");
		} catch (error) {
			this._fail(error);
		}
	}

	private _whenFilesChosen = (): void => {
		const files: File[] = Array.from(this._fileInput.files!);
		// Choosing the same file again should import it again.
		this._fileInput.value = "";
		this._importFiles(files);
	}

	private _whenFilesDraggedOver = (event: DragEvent): void => {
		if (!event.dataTransfer!.types.includes("Files")) return;
		// Otherwise the browser leaves the page to show the file.
		event.preventDefault();
		event.dataTransfer!.dropEffect = this._data == null ? "none" : "copy";
		this.container.classList.toggle("fileDrop", this._data != null);
	}

	private _whenFilesDragLeft = (event: DragEvent): void => {
		if (!this.container.contains(event.relatedTarget as Node | null)) this.container.classList.remove("fileDrop");
	}

	private _whenFilesDropped = (event: DragEvent): void => {
		if (!event.dataTransfer!.types.includes("Files")) return;
		event.preventDefault();
		this.container.classList.remove("fileDrop");
		this._importFiles(Array.from(event.dataTransfer!.files));
	}

	/** Makes a project from each .json song, like File > Import does, first in the section being shown. */
	private async _importFiles(files: File[]): Promise<void> {
		if (this._data == null || files.length == 0) return;
		const user: AccountUser = this._user!;
		const folder: string = this._section;
		const projects: ProjectInfo[] = this._projectsIn(folder);
		const firstOrder: number = (projects.length == 0 ? 0 : projects[0].order) - files.length;
		const failures: string[] = [];
		this._error = "";
		this._showMessage("Importing…");
		await Promise.all(files.map(async (file: File, index: number) => {
			try {
				if (!file.name.toLowerCase().endsWith(".json")) throw new Error("it isn't a .json file");
				const json: unknown = JSON.parse(await file.text());
				if (typeof json != "object" || json == null) throw new Error("it isn't a song");
				const song: Song = new Song();
				song.fromJsonObject(json);
				const project: ProjectInfo = await createProject(user, song.toBase64String(), folder, firstOrder + index, false, defaultThumbnailSource);
				this._data!.projects.push(project);
			} catch (error) {
				failures.push(file.name + " (" + describeError(error) + ")");
			}
		}));
		if (this._closed) return;
		if (failures.length > 0) this._error = "Couldn't import " + failures.join(", ") + ".";
		this._render();
	}

	/** `choice` is "blank", "current" (the song in the editor), or a template's id. */
	private async _createProject(choice: string): Promise<void> {
		const user: AccountUser = this._user!;
		// Templates are made by turning projects into them, so new songs are always projects.
		const folder: string = this._section;
		const projects: ProjectInfo[] = this._projectsIn(folder);
		// New projects go first.
		const order: number = projects.length == 0 ? 0 : projects[0].order - 1;
		this._error = "";
		this._showMessage("Creating…");
		try {
			let project: ProjectInfo;
			if (choice == "current") {
				const song: string = this._doc.song.toBase64String();
				// Keep the thumbnail chosen for the project the song came from.
				const thumbnailSource: ThumbnailSource = this._session.active ? this._session.thumbnailSource : defaultThumbnailSource;
				project = await createProject(user, song, folder, order, false, thumbnailSource);
				// Keep saving the song in the editor to its new project.
				this._session.attach(project.id, song, thumbnailSource);
			} else if (choice == "blank") {
				const song: Song = new Song();
				setDefaultInstruments(song);
				song.scale = this._doc.prefs.defaultScale;
				project = await createProject(user, song.toBase64String(), folder, order, false, defaultThumbnailSource);
			} else {
				const source: ProjectInfo = this._data!.projects.find((project: ProjectInfo) => project.id == choice)!;
				project = await copyProject(user, source, source.title, folder, order, false);
			}
			if (this._closed) return;
			this._data!.projects.push(project);
			if (choice == "current") {
				this._render();
			} else {
				this._openProject(project);
			}
		} catch (error) {
			this._fail(error);
		}
	}

	private async _openProject(project: ProjectInfo): Promise<void> {
		if (this._session.active && this._session.projectId == project.id) {
			this._close();
			return;
		}
		this._showMessage("Opening " + project.title + "…");
		try {
			// Finish saving the song being replaced while downloading the new one.
			const [, song] = await Promise.all([this._session.flush(), this._loadSong(project)]);
			if (this._closed) return;
			this._session.open(project.id, song, project.thumbnailSource);
			// Projects saved before thumbnails showed patterns get one right away.
			if (project.thumbnail == "") this._session.setThumbnailSource(project.thumbnailSource);
		} catch (error) {
			this._fail(error);
		}
	}

	private _loadSong(project: ProjectInfo): Promise<string> {
		let load: Promise<string> | undefined = this._songLoads[project.id];
		if (load == undefined) {
			load = loadProjectSong(this._user!, project.id);
			this._songLoads[project.id] = load;
			// Try again next time. Opening the project reports the error.
			load.catch(() => delete this._songLoads[project.id]);
		}
		return load;
	}

	private _createFolder = (): void => {
		const data: HubData = this._data!;
		const folder: FolderInfo = { id: newId(), name: "New folder", order: data.folders.reduce((max: number, folder: FolderInfo) => Math.max(max, folder.order + 1), 0) };
		data.folders.push(folder);
		this._section = folder.id;
		this._search.value = "";
		this._error = "";
		this._save({ ["folders/" + folder.id]: { name: folder.name, order: folder.order } });
		this._renameFolder(folder, this._body.querySelector<HTMLElement>(".hubSectionName")!);
	}

	private _renameFolder(folder: FolderInfo, heading: HTMLElement): void {
		this._editName(heading, folder.name, maxFolderNameLength, null, (name: string) => {
			folder.name = name;
			this._save({ ["folders/" + folder.id + "/name"]: name });
		});
	}

	private _deleteFolder(folder: FolderInfo): void {
		if (!window.confirm("Delete the folder \"" + folder.name + "\"? Its projects will move to Projects.")) return;
		const data: HubData = this._data!;
		const moved: ProjectInfo[] = this._projectsIn(folder.id);
		const projects: ProjectInfo[] = this._projectsIn(looseSection).concat(moved);
		const updates: Record<string, unknown> = { ["folders/" + folder.id]: null };
		for (const project of moved) {
			project.folder = looseSection;
			updates["projects/" + project.id + "/folder"] = looseSection;
		}
		data.folders = data.folders.filter((other: FolderInfo) => other != folder);
		this._section = looseSection;
		this._save({ ...updates, ...this._renumber(projects) });
	}

	private _signOut = async (): Promise<void> => {
		this._showMessage("Signing out…");
		try {
			await this._session.flush();
			await signOut();
		} catch (error) {
			this._fail(error);
			return;
		}
		this._session.setUser(null);
		this._user = null;
		this._data = null;
		if (!this._closed) this._showSignIn("");
	}
}
