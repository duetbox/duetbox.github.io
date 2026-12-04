// Copyright (c) 2012-2022 John Nesky and contributing authors, distributed under the MIT license, see accompanying the LICENSE.md file.

// DuetBox: the song hub, where signed-in people keep their projects and templates (see Projects).
// It's a page of its own that covers the editor, opened like a prompt so the browser's back
// button and Escape return to the song. Folders work like a file browser: they're shown in the
// grid next to projects, opened by clicking, and the path bar leads back out of them.

import { HTML, SVG } from "imperative-html/dist/esm/elements-strict";
import { Config, DictionaryArray } from "../synth/SynthConfig";
import { Song } from "../synth/synth";
import { ColorConfig, ChannelColors } from "./ColorConfig";
import { SongDocument } from "./SongDocument";
import { Prompt } from "./Prompt";
import { setDefaultInstruments } from "./changes";
import { AccountUser, getSignedInUser, prepareSignIn, signIn, signOut, wasSignedIn } from "./Account";
import { FolderInfo, HubData, InvitedInfo, InviteInfo, MemberInfo, ProjectInfo, Role, SharedFolderInfo, SharedLink, ThumbnailSource, createProject, defaultThumbnailSource, describeMember, describeThumbnail, emailKey, findSharedLink, loadHub, loadProjectSong, loadVersionSong, makeJoinLink, newId, placePath, removeProject, renameProject, sharedPlace, storeProject, updateHub } from "./Projects";
import { ProjectSession } from "./ProjectSession";
import { save } from "./ExportPrompt";

const { button, div, img, input, option, p, select, span, strong } = HTML;

/** Song titles are limited to this many characters, see ChangeSongTitle. */
const maxTitleLength: number = 30;
const maxFolderNameLength: number = 40;

/** A folder the hub can show: the top of a place (folder ""), or a folder in it. See ProjectInfo.place. */
interface HubLocation {
	readonly place: string;
	readonly folder: string;
}

/** The account's own songs, outside any folder. */
const topLevel: HubLocation = { place: "", folder: "" };

/** A folder in the path bar. */
type Crumb = HubLocation & { readonly name: string };

/** A shared folder can only be moved among the account's own folders, since it's only placed there for this account. */
type Dragged = { kind: "project", project: ProjectInfo } | { kind: "folder", folder: FolderInfo } | { kind: "shared", shared: SharedFolderInfo };
/** What a folder tile shows: one of the account's own folders, a folder in a shared folder, or a shared folder itself. */
type FolderItem = FolderInfo | SharedFolderInfo;

const roleNames: Record<Role, string> = {
	owner: "Owner",
	editor: "Can edit",
	viewer: "Can view",
};

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function byName(a: { name: string }, b: { name: string }): number {
	return a.name.localeCompare(b.name);
}

function byOrder(a: FolderItem, b: FolderItem): number {
	return a.order - b.order || byName(a, b);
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

/** A folder, with two people on it if it's shared. */
function drawFolderIcon(shared: boolean): SVGSVGElement {
	return SVG.svg({ class: "hubFolderIcon", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round" },
		SVG.path({ d: "M2.5 6.5a1.5 1.5 0 0 1 1.5-1.5h5l2 2.5h9a1.5 1.5 0 0 1 1.5 1.5v9.5a1.5 1.5 0 0 1-1.5 1.5h-16a1.5 1.5 0 0 1-1.5-1.5z" }),
		shared ? SVG.circle({ cx: "9.5", cy: "12", r: "1.8" }) : "",
		shared ? SVG.circle({ cx: "15", cy: "12", r: "1.8" }) : "",
		shared ? SVG.path({ d: "M6.5 17.5c.4-1.6 1.6-2.4 3-2.4s2.6.8 3 2.4M12 17.5c.4-1.6 1.6-2.4 3-2.4s2.6.8 3 2.4" }) : "",
	);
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
	/** The folder being shown. */
	private _location: HubLocation = topLevel;
	private _dragged: Dragged | null = null;
	/** Shown under the projects until the next action, e.g. when saving a change failed. */
	private _error: string = "";
	/** Songs downloaded since the pointer went over their cards, by project id, so they open sooner when clicked. */
	private readonly _songLoads: Record<string, Promise<string>> = {};
	/** The name on each folder's tile in the grid, by folder id, for renaming new folders. */
	private _folderLabels: Record<string, HTMLElement> = {};
	/** The shared folder whose sharing settings are open, if any. */
	private _sharing: string | null = null;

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
			this._session.pendingJoinCode == null ? "" : p(strong("Sign in to join the shared folder you were invited to.")),
			p("Sign in to keep your songs in one place. The hub saves your projects as you edit them, sorts them into folders, shares folders with other people, keeps templates to start new songs from, and can open a pinned project whenever you visit DuetBox."),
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
		const joinCode: string | null = this._session.pendingJoinCode;
		this._session.pendingJoinCode = null;
		if (joinCode != null) {
			this._join(joinCode);
		} else {
			this._render();
		}
	}

	/** Reports a failed change and shows what's actually saved. */
	private _fail(error: unknown): void {
		console.error(error);
		if (this._closed) return;
		this._error = "That didn't work: " + describeError(error);
		this._load(this._user!);
	}

	/** Shows a change that was already made to the hub data, and saves it. Keys are like updateHub's. */
	private async _save(updates: Record<string, unknown>): Promise<void> {
		this._render();
		try {
			await updateHub(this._user!, updates);
		} catch (error) {
			this._fail(error);
		}
	}

	/** The database path of the account's own songs, see placePath. */
	private get _personalPath(): string {
		return placePath(this._user!, "");
	}

	private _sharedAt(place: string): SharedFolderInfo | undefined {
		return this._data!.shared.find((shared: SharedFolderInfo) => shared.place == place);
	}

	/** What the account can do with projects and folders in a place. */
	private _canEdit(place: string): boolean {
		return place == "" || (this._sharedAt(place)?.role ?? "viewer") != "viewer";
	}

	private _findFolder(place: string, id: string): FolderInfo | undefined {
		return this._data!.folders.find((folder: FolderInfo) => folder.place == place && folder.id == id);
	}

	/** `folder` if it exists in the place, or "" for the top level, e.g. if it was deleted on another device. */
	private _existingFolder(place: string, folder: string): string {
		return folder != "" && this._findFolder(place, folder) != undefined ? folder : "";
	}

	/** Whether a folder is `ancestor` or inside it, in the same place. */
	private _isWithin(place: string, folder: string, ancestor: string): boolean {
		// Guards against folders inside each other in a loop, e.g. after moving them on two devices at once.
		const seen: Set<string> = new Set();
		for (let current: string = folder; current != "" && !seen.has(current); current = this._existingFolder(place, this._findFolder(place, current)?.parent ?? "")) {
			if (current == ancestor) return true;
			seen.add(current);
		}
		return false;
	}

	/** The projects (not templates) directly in a folder, in the order they're shown. */
	private _projectsIn(location: HubLocation): ProjectInfo[] {
		return this._data!.projects
			.filter((project: ProjectInfo) => !project.template && project.place == location.place && this._existingFolder(project.place, project.folder) == location.folder)
			.sort((a: ProjectInfo, b: ProjectInfo) => a.order - b.order || b.updated - a.updated);
	}

	private _templates(): ProjectInfo[] {
		return this._data!.projects
			.filter((project: ProjectInfo) => project.template)
			.sort((a: ProjectInfo, b: ProjectInfo) => a.order - b.order || b.updated - a.updated);
	}

	/** The projects or templates shown next to a project, including it. */
	private _siblingsOf(project: ProjectInfo): ProjectInfo[] {
		return project.template ? this._templates() : this._projectsIn({ place: project.place, folder: this._existingFolder(project.place, project.folder) });
	}

	private _foldersIn(location: HubLocation): FolderInfo[] {
		return this._data!.folders.filter((folder: FolderInfo) => folder.place == location.place && folder.id != location.folder && this._existingFolder(folder.place, folder.parent) == location.folder);
	}

	/** The shared folders the account put in one of its own folders. */
	private _sharedIn(location: HubLocation): SharedFolderInfo[] {
		if (location.place != "") return [];
		return this._data!.shared.filter((shared: SharedFolderInfo) => this._existingFolder("", shared.parent) == location.folder);
	}

	/** The folders and shared folders in a folder, in the order they're shown. */
	private _folderItemsIn(location: HubLocation): FolderItem[] {
		return [...this._sharedIn(location), ...this._foldersIn(location)].sort(byOrder);
	}

	/** The folders from the top level down to the one being shown. */
	private _path(): Crumb[] {
		const crumbs: Crumb[] = [];
		let { place, folder } = this._location;
		const seen: Set<string> = new Set();
		while (!seen.has(place + folder)) {
			seen.add(place + folder);
			if (folder != "") {
				const info: FolderInfo = this._findFolder(place, folder)!;
				crumbs.unshift({ name: info.name, place, folder });
				folder = this._existingFolder(place, info.parent);
			} else if (place != "") {
				const shared: SharedFolderInfo = this._sharedAt(place)!;
				crumbs.unshift({ name: shared.name, place, folder });
				place = "";
				folder = this._existingFolder("", shared.parent);
			} else {
				crumbs.unshift({ name: "Projects", place, folder });
				break;
			}
		}
		return crumbs;
	}

	/** Whether a project is the one the editor is saving to. */
	private _isOpen(project: ProjectInfo): boolean {
		return this._session.active && this._session.projectId == project.id && this._session.place == project.place;
	}

	/** The project's latest song: the editor's if it's open there, since that may not be saved yet. */
	private _latestSong(project: ProjectInfo): Promise<string> {
		return this._isOpen(project) ? Promise.resolve(this._doc.song.toBase64String()) : this._loadSong(project);
	}

	private _go(location: HubLocation): void {
		this._location = { place: location.place, folder: location.folder };
		this._search.value = "";
		this._error = "";
		this._render();
	}

	private _render = (): void => {
		const data: HubData = this._data!;
		this._renderAccount(this._user!);
		this._search.hidden = false;
		this._folderLabels = {};
		const query: string = this._search.value.trim().toLowerCase();

		// The folder being shown may have been deleted, or the account removed from a shared folder.
		if (this._location.place != "" && this._sharedAt(this._location.place) == undefined) this._location = topLevel;
		const location: HubLocation = { place: this._location.place, folder: this._existingFolder(this._location.place, this._location.folder) };
		this._location = location;
		const canEdit: boolean = this._canEdit(location.place);

		const grid: HTMLDivElement = div({ class: "hubGrid" });
		if (query == "") {
			for (const item of this._folderItemsIn(location)) grid.appendChild("role" in item ? this._sharedTile(item, true) : this._folderTile(item, canEdit));
			for (const project of this._projectsIn(location)) grid.appendChild(this._card(project, canEdit));
			if (grid.childElementCount == 0) {
				grid.appendChild(p({ class: "hubDim hubEmpty" }, canEdit
					? "This folder is empty. Start a song above, import .json files, or drag songs and folders here."
					: "This folder is empty."));
			}
		} else {
			// Searching looks through every folder: matching folders first, then songs, most recently edited first.
			const matches = (name: string): boolean => name.toLowerCase().includes(query);
			for (const shared of data.shared.filter((shared: SharedFolderInfo) => matches(shared.name)).sort(byName)) grid.appendChild(this._sharedTile(shared, false));
			for (const folder of data.folders.filter((folder: FolderInfo) => matches(folder.name)).sort(byName)) grid.appendChild(this._folderTile(folder, false));
			const projects: ProjectInfo[] = data.projects.filter((project: ProjectInfo) => matches(project.title)).sort((a: ProjectInfo, b: ProjectInfo) => b.updated - a.updated);
			for (const project of projects) grid.appendChild(this._card(project, false));
			if (grid.childElementCount == 0) grid.appendChild(p({ class: "hubDim hubEmpty" }, "No songs or folders match your search."));
		}

		const sharing: SharedFolderInfo | undefined = data.shared.find((shared: SharedFolderInfo) => shared.id == this._sharing);
		this._body.replaceChildren(
			query == "" ? this._invitations() : "",
			query == "" && canEdit ? this._startBand() : "",
			div({ class: "hubMain" }, this._toolbar(query != ""), grid),
			this._error == "" || sharing != undefined ? "" : p({ class: "hubError hubMainError" }, this._error),
			sharing == undefined ? "" : this._sharingDialog(sharing),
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

	/** Email invitations to shared folders, waiting to be accepted. */
	private _invitations(): HTMLDivElement | string {
		const invites: InviteInfo[] = this._data!.invites;
		if (invites.length == 0) return "";
		const strip: HTMLDivElement = div({ class: "hubInvites" });
		for (const invite of invites) {
			const acceptButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "Accept");
			const declineButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "Decline");
			acceptButton.addEventListener("click", () => this._acceptInvite(invite));
			declineButton.addEventListener("click", () => this._declineInvite(invite));
			strip.appendChild(div({ class: "hubInvite" },
				drawFolderIcon(true),
				span({ class: "hubInviteText" }, invite.from + " invited you to ", strong(invite.name), span({ class: "hubDim" }, " · " + roleNames[invite.role])),
				acceptButton,
				declineButton,
			));
		}
		return strip;
	}

	/** The ways to start a song: blank, a copy of the song in the editor, or one of the templates, which are only shown here. */
	private _startBand(): HTMLDivElement {
		const crumbs: Crumb[] = this._path();
		const currentSource: ThumbnailSource = this._session.active ? this._session.thumbnailSource : defaultThumbnailSource;
		const tiles: HTMLDivElement = div({ class: "hubStartTiles" },
			this._startTile("blank", "Blank song", div({ class: "hubBlankPreview" }, "+")),
			this._startTile("current", "Song in the editor", drawThumbnail(describeThumbnail(this._doc.song, currentSource))),
		);
		const templates: ProjectInfo[] = this._templates();
		for (const template of templates) tiles.appendChild(this._templateTile(template));
		if (templates.length == 0) {
			tiles.appendChild(p({ class: "hubDim hubStartHint" }, "To start songs from a template, choose \"Turn into template\" in a song's ⋯ menu, or drag the song here."));
		}
		const band: HTMLDivElement = div({ class: "hubStart" },
			div({ class: "hubStartHeading" },
				span("Start a new song"),
				crumbs.length < 2 ? "" : span({ class: "hubDim" }, "in " + crumbs[crumbs.length - 1].name),
			),
			tiles,
		);
		// Dropping one of the account's own songs anywhere in the band turns it into a template, after the others.
		const accepts = (dragged: Dragged | null): dragged is { kind: "project", project: ProjectInfo } =>
			dragged != null && dragged.kind == "project" && !dragged.project.template && dragged.project.place == "";
		band.addEventListener("dragover", (event: DragEvent) => {
			if (!accepts(this._dragged)) return;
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
			if (!accepts(dragged)) return;
			this._error = "";
			this._makeTemplate(dragged.project);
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

	/** The path bar leading back out of the folder, and what can be added to it. */
	private _toolbar(searching: boolean): HTMLDivElement {
		const toolbar: HTMLDivElement = div({ class: "hubToolbar" });
		if (searching) {
			toolbar.appendChild(span({ class: "hubSectionName" }, "Search results"));
			return toolbar;
		}
		const crumbs: Crumb[] = this._path();
		const upButton: HTMLButtonElement = button({ class: "hubUpButton", title: crumbs.length < 2 ? "" : "Back to " + crumbs[crumbs.length - 2].name },
			SVG.svg({ width: "16", height: "16", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2.5", "stroke-linecap": "round", "stroke-linejoin": "round" },
				SVG.path({ d: "M19 12H5M12 19l-7-7 7-7" }),
			),
		);
		upButton.disabled = crumbs.length < 2;
		upButton.addEventListener("click", () => this._go(crumbs[crumbs.length - 2]));
		const pathBar: HTMLDivElement = div({ class: "hubPath" }, upButton);
		crumbs.forEach((crumb: Crumb, index: number) => {
			if (index > 0) pathBar.appendChild(span({ class: "hubDim" }, "›"));
			const crumbButton: HTMLButtonElement = button({ class: "hubCrumb" + (index == crumbs.length - 1 ? " current" : ""), title: crumb.name }, crumb.name);
			crumbButton.addEventListener("click", () => this._go(crumb));
			this._makeDropTarget(crumbButton, crumb);
			pathBar.appendChild(crumbButton);
		});
		toolbar.appendChild(pathBar);

		const place: string = this._location.place;
		const shared: SharedFolderInfo | undefined = this._sharedAt(place);
		if (shared != undefined) {
			const shareButton: HTMLButtonElement = button({ class: "hubSmallButton" }, shared.role == "owner" ? "Share" : "People");
			shareButton.addEventListener("click", () => this._openSharing(shared));
			toolbar.appendChild(shareButton);
			if (shared.role == "viewer") toolbar.appendChild(span({ class: "hubBadge" }, "View only"));
		}
		if (this._canEdit(place)) {
			const folderButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "New folder");
			folderButton.addEventListener("click", this._createFolder);
			toolbar.appendChild(folderButton);
		}
		if (place == "") {
			const sharedButton: HTMLButtonElement = button({ class: "hubSmallButton", title: "A folder other people can be invited to" }, "New shared folder");
			sharedButton.addEventListener("click", this._createSharedFolder);
			toolbar.appendChild(sharedButton);
		}
		if (this._canEdit(place)) {
			const importButton: HTMLButtonElement = button({ class: "hubSmallButton", title: "Or drop .json files anywhere on the hub" }, "Import .json");
			importButton.addEventListener("click", () => this._fileInput.click());
			toolbar.append(importButton, this._fileInput);
		}
		return toolbar;
	}

	/** A folder in the grid: clicking opens it, and projects and folders can be dropped on it. */
	private _tile(id: string, name: string, detail: string, shared: boolean, location: HubLocation, menu: HTMLElement | string, dragged: Exclude<Dragged, { kind: "project" }> | null): HTMLDivElement {
		const label: HTMLDivElement = div({ class: "hubFolderName", title: name }, name);
		this._folderLabels[id] = label;
		const tile: HTMLDivElement = div({ class: "hubFolder", draggable: String(dragged != null), title: "Open " + name },
			drawFolderIcon(shared),
			div({ class: "hubFolderText" }, label, div({ class: "hubDim hubFolderDetail" }, detail)),
			menu,
		);
		tile.addEventListener("click", () => this._go(location));
		if (dragged != null) this._makeReorderable(tile, dragged.kind == "folder" ? dragged.folder : dragged.shared, location);
		this._makeDropTarget(tile, location);
		if (dragged != null) {
			tile.addEventListener("dragstart", (event: DragEvent) => {
				this._dragged = dragged;
				event.dataTransfer!.effectAllowed = "move";
				event.dataTransfer!.setData("text/plain", name);
				tile.classList.add("dragging");
			});
			tile.addEventListener("dragend", () => {
				tile.classList.remove("dragging");
				this._whenDragEnded();
			});
		}
		return tile;
	}

	/**
	 * Lets folders next to a folder tile be dropped near its sides to put them before or after it.
	 * Dropped elsewhere they go inside it, which _makeDropTarget handles, so this runs first and stops it.
	 */
	private _makeReorderable(tile: HTMLElement, item: FolderItem, location: HubLocation): void {
		const sideOf = (event: DragEvent): { moved: FolderItem, after: boolean } | null => {
			const dragged: Dragged | null = this._dragged;
			if (dragged == null || dragged.kind == "project") return null;
			const moved: FolderItem = dragged.kind == "folder" ? dragged.folder : dragged.shared;
			if (moved == item || !this._folderItemsIn(this._location).includes(moved)) return null;
			const rect: DOMRect = tile.getBoundingClientRect();
			// Folders that can't go inside reorder wherever they're dropped.
			const edge: number = this._canDrop(dragged, location) ? rect.width / 4 : rect.width / 2;
			if (event.clientX < rect.left + edge) return { moved, after: false };
			if (event.clientX > rect.right - edge) return { moved, after: true };
			return null;
		};
		tile.addEventListener("dragover", (event: DragEvent) => {
			const side: { moved: FolderItem, after: boolean } | null = sideOf(event);
			tile.classList.toggle("dropBefore", side != null && !side.after);
			tile.classList.toggle("dropAfter", side != null && side.after);
			if (side == null) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			tile.classList.remove("dropTarget");
		});
		tile.addEventListener("dragleave", (event: DragEvent) => {
			if (!tile.contains(event.relatedTarget as Node | null)) tile.classList.remove("dropBefore", "dropAfter");
		});
		tile.addEventListener("drop", (event: DragEvent) => {
			const side: { moved: FolderItem, after: boolean } | null = sideOf(event);
			tile.classList.remove("dropBefore", "dropAfter");
			if (side == null) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			this._dragged = null;
			this._error = "";
			const items: FolderItem[] = this._folderItemsIn(this._location).filter((other: FolderItem) => other != side.moved);
			items.splice(items.indexOf(item) + (side.after ? 1 : 0), 0, side.moved);
			this._save(this._renumberFolders(items));
		});
	}

	/** Gives the folders in a list consecutive orders, returning the changes to save. */
	private _renumberFolders(items: FolderItem[]): Record<string, unknown> {
		const updates: Record<string, unknown> = {};
		items.forEach((item: FolderItem, order: number) => {
			if (item.order == order) return;
			item.order = order;
			// Each member orders shared folders among their own folders.
			updates[("role" in item ? this._personalPath + "shared/" : placePath(this._user!, item.place) + "folders/") + item.id + "/order"] = order;
		});
		return updates;
	}

	private _countItems(location: HubLocation): string {
		const count: number = this._sharedIn(location).length + this._foldersIn(location).length + this._projectsIn(location).length;
		return count == 0 ? "Empty" : count == 1 ? "1 item" : count + " items";
	}

	/** Folders in search results can't be dragged, since they aren't shown where they are. */
	private _folderTile(folder: FolderInfo, draggable: boolean): HTMLDivElement {
		const location: HubLocation = { place: folder.place, folder: folder.id };
		const menu: HTMLElement | string = !this._canEdit(folder.place) ? "" : this._menu([["rename", "Rename"], ["delete", "Delete"]], (action: string) => {
			if (action == "rename") this._renameFolder(folder);
			if (action == "delete") this._deleteFolder(folder);
		});
		return this._tile(folder.id, folder.name, this._countItems(location), false, location, menu, draggable ? { kind: "folder", folder } : null);
	}

	private _sharedTile(shared: SharedFolderInfo, draggable: boolean): HTMLDivElement {
		const isOwner: boolean = shared.role == "owner";
		const options: [string, string][] = isOwner
			? [["share", "Share…"], ["rename", "Rename"], ["delete", "Delete"]]
			: [["share", "People…"], ["leave", "Leave"]];
		const menu: HTMLElement = this._menu(options, (action: string) => {
			switch (action) {
				case "share": this._openSharing(shared); break;
				case "rename": this._renameShared(shared); break;
				case "delete": this._deleteShared(shared); break;
				case "leave": this._leaveShared(shared); break;
			}
		});
		const people: number = shared.members.length;
		const detail: string = "Shared with " + (people == 1 ? "nobody yet" : people - 1 == 1 ? "1 person" : (people - 1) + " people") + (shared.role == "viewer" ? " · view only" : "");
		return this._tile(shared.id, shared.name, detail, true, { place: shared.place, folder: "" }, menu, draggable ? { kind: "shared", shared } : null);
	}

	/** A ⋯ menu, calling `choose` with the value of the option picked. Options without a value are shown disabled. */
	private _menu(options: [string, string][], choose: (action: string) => void): HTMLDivElement {
		const menu: HTMLSelectElement = select({ title: "More" },
			option({ selected: true, disabled: true, hidden: false }, "⋯"),
			...options.map(([value, label]: [string, string]) => value == "" ? option({ disabled: true }, label) : option({ value }, label)),
		);
		menu.addEventListener("click", (event: Event) => event.stopPropagation());
		menu.addEventListener("change", () => {
			const action: string = menu.value;
			menu.selectedIndex = 0;
			this._error = "";
			choose(action);
		});
		return div({ class: "selectContainer menu hubCardMenu" }, menu);
	}

	/** Lets projects and folders be dropped on an element to move them into a folder. */
	private _makeDropTarget(element: HTMLElement, target: HubLocation): void {
		element.addEventListener("dragover", (event: DragEvent) => {
			if (this._dragged == null || !this._canDrop(this._dragged, target)) return;
			event.preventDefault();
			element.classList.add("dropTarget");
		});
		element.addEventListener("dragleave", (event: DragEvent) => {
			if (!element.contains(event.relatedTarget as Node | null)) element.classList.remove("dropTarget");
		});
		element.addEventListener("drop", (event: DragEvent) => {
			event.preventDefault();
			element.classList.remove("dropTarget");
			const dragged: Dragged | null = this._dragged;
			this._dragged = null;
			if (dragged == null || !this._canDrop(dragged, target)) return;
			this._error = "";
			switch (dragged.kind) {
				case "project": this._moveProject(dragged.project, target); break;
				case "folder": this._moveFolder(dragged.folder, target); break;
				case "shared": {
					const path: string = this._personalPath + "shared/" + dragged.shared.id + "/";
					dragged.shared.order = this._folderItemsIn(target).length;
					dragged.shared.parent = target.folder;
					this._save({ [path + "parent"]: target.folder, [path + "order"]: dragged.shared.order });
					break;
				}
			}
		});
	}

	private _canDrop(dragged: Dragged, target: HubLocation): boolean {
		if (!this._canEdit(target.place)) return false;
		switch (dragged.kind) {
			case "project": {
				const project: ProjectInfo = dragged.project;
				return this._canEdit(project.place) && (project.template || project.place != target.place || this._existingFolder(project.place, project.folder) != target.folder);
			}
			case "folder": {
				const folder: FolderInfo = dragged.folder;
				if (!this._canEdit(folder.place)) return false;
				if (folder.place == target.place) return target.folder != this._existingFolder(folder.place, folder.parent) && !this._isWithin(folder.place, target.folder, folder.id);
				// Shared folders can't go inside other places, so neither can the account's own folders with shared folders in them.
				return folder.place != "" || !this._data!.shared.some((shared: SharedFolderInfo) => this._isWithin("", this._existingFolder("", shared.parent), folder.id));
			}
			case "shared":
				return target.place == "" && target.folder != this._existingFolder("", dragged.shared.parent);
		}
	}

	private _whenDragEnded = (): void => {
		this._dragged = null;
		for (const element of Array.from(this._body.querySelectorAll(".dropTarget, .dropBefore, .dropAfter"))) {
			element.classList.remove("dropTarget", "dropBefore", "dropAfter");
		}
	}

	/** Cards in search results and in folders the account can only view can't be dragged. */
	private _card(project: ProjectInfo, draggable: boolean): HTMLDivElement {
		const data: HubData = this._data!;
		const isOpen: boolean = this._isOpen(project);
		const isPinned: boolean = project.place == "" && data.pinned == project.id;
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
		const isOpen: boolean = this._isOpen(project);
		const canEdit: boolean = this._canEdit(project.place);
		const options: [string, string][] = [];
		if (project.template) {
			options.push(["use", "New song from this"], ["open", isOpen ? "Back to editing it" : "Edit template"]);
		}
		if (canEdit) {
			// The open project's title is in the editor, and gets saved from there.
			options.push(isOpen ? ["", "Rename it in the title box"] : ["rename", "Rename"]);
		}
		options.push(["copy", canEdit ? "Make a copy" : "Copy to my projects"]);
		// Pins and templates are the account's own.
		if (project.place == "") {
			options.push(["pin", this._data!.pinned == project.id ? "Unpin" : "Pin (open on visit)"]);
			options.push(["template", project.template ? "Turn into project" : "Turn into template"]);
		}
		options.push(["download", "Download .json"]);
		if (canEdit) options.push(["delete", "Delete"]);
		return this._menu(options, (action: string) => {
			switch (action) {
				case "use": this._createProject(project.id); break;
				case "open": this._openProject(project); break;
				case "rename": this._renameProject(project, title); break;
				case "copy": this._copyProject(project); break;
				case "pin": this._togglePin(project); break;
				case "template": project.template ? this._moveProject(project, this._canEdit(this._location.place) ? this._location : topLevel) : this._makeTemplate(project); break;
				case "download": this._downloadProject(project); break;
				case "delete": this._deleteProject(project); break;
			}
		});
	}

	/** Lets a card or template tile be dragged to reorder it or move it into a folder, or dropped on to put something next to it. */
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
		// Templates are the account's own, so songs in shared folders can't become templates.
		const accepts = (dragged: Dragged | null): dragged is { kind: "project", project: ProjectInfo } =>
			dragged != null && dragged.kind == "project" && dragged.project != project && this._canEdit(dragged.project.place) && (!project.template || dragged.project.place == "");
		element.addEventListener("dragover", (event: DragEvent) => {
			if (!accepts(this._dragged)) return;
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
			if (!accepts(dragged)) return;
			this._error = "";
			this._moveProjectNextTo(dragged.project, project, this._dropsAfter(element, event));
		});
	}

	/** Whether something dropped at the event's position goes after the card rather than before it. */
	private _dropsAfter(card: HTMLElement, event: DragEvent): boolean {
		const rect: DOMRect = card.getBoundingClientRect();
		return event.clientX > rect.left + rect.width / 2;
	}

	/** Gives the projects in a list consecutive orders, returning the changes to save. */
	private _renumber(projects: ProjectInfo[]): Record<string, unknown> {
		const updates: Record<string, unknown> = {};
		projects.forEach((project: ProjectInfo, order: number) => {
			if (project.order == order) return;
			project.order = order;
			updates[placePath(this._user!, project.place) + "projects/" + project.id + "/order"] = order;
		});
		return updates;
	}

	private _moveProjectNextTo(moved: ProjectInfo, target: ProjectInfo, after: boolean): void {
		if (moved.place != target.place) {
			this._moveProject(moved, { place: target.place, folder: this._existingFolder(target.place, target.folder) });
			return;
		}
		const path: string = placePath(this._user!, moved.place) + "projects/" + moved.id + "/";
		const folder: string = target.template ? "" : this._existingFolder(target.place, target.folder);
		const updates: Record<string, unknown> = {};
		if (moved.template != target.template || this._existingFolder(moved.place, moved.folder) != folder) {
			moved.template = target.template;
			moved.folder = folder;
			updates[path + "template"] = moved.template;
			updates[path + "folder"] = moved.folder;
		}
		const projects: ProjectInfo[] = this._siblingsOf(target).filter((project: ProjectInfo) => project != moved);
		projects.splice(projects.indexOf(target) + (after ? 1 : 0), 0, moved);
		this._save({ ...updates, ...this._renumber(projects) });
	}

	private _makeTemplate(project: ProjectInfo): void {
		const templates: ProjectInfo[] = this._templates();
		project.template = true;
		project.folder = "";
		project.order = templates.length == 0 ? 0 : templates[templates.length - 1].order + 1;
		const path: string = this._personalPath + "projects/" + project.id + "/";
		this._save({ [path + "template"]: true, [path + "folder"]: "", [path + "order"]: project.order });
	}

	/** Moves a project or template into a folder as a project, after the projects already there. */
	private _moveProject(project: ProjectInfo, target: HubLocation): void {
		const others: ProjectInfo[] = this._projectsIn(target);
		const order: number = others.length == 0 ? 0 : others[others.length - 1].order + 1;
		if (project.place != target.place) {
			this._relocate([[project, { ...project, place: target.place, folder: target.folder, order, template: false }]], []);
			return;
		}
		project.template = false;
		project.folder = target.folder;
		project.order = order;
		const path: string = placePath(this._user!, project.place) + "projects/" + project.id + "/";
		this._save({ [path + "template"]: false, [path + "folder"]: target.folder, [path + "order"]: order });
	}

	/** Moves a folder into another one, with everything in it, after the folders already there. */
	private _moveFolder(folder: FolderInfo, target: HubLocation): void {
		const order: number = this._folderItemsIn(target).length;
		if (folder.place == target.place) {
			folder.parent = target.folder;
			folder.order = order;
			const path: string = placePath(this._user!, folder.place) + "folders/" + folder.id + "/";
			this._save({ [path + "parent"]: target.folder, [path + "order"]: order });
			return;
		}
		const data: HubData = this._data!;
		const folders: FolderInfo[] = data.folders.filter((other: FolderInfo) => other.place == folder.place && this._isWithin(folder.place, other.id, folder.id));
		const projects: ProjectInfo[] = data.projects.filter((project: ProjectInfo) => project.place == folder.place && !project.template && this._isWithin(folder.place, this._existingFolder(folder.place, project.folder), folder.id));
		this._relocate(
			projects.map((project: ProjectInfo): [ProjectInfo, ProjectInfo] => [project, { ...project, place: target.place }]),
			folders.map((other: FolderInfo): [FolderInfo, FolderInfo] => [other, other == folder ? { ...other, place: target.place, parent: target.folder, order } : { ...other, place: target.place }]),
		);
	}

	/**
	 * Moves projects and folders to another place (see ProjectInfo.place), which means saving them
	 * there and deleting them where they were. Each pair is how it was and how it will be.
	 */
	private async _relocate(projects: [ProjectInfo, ProjectInfo][], folders: [FolderInfo, FolderInfo][]): Promise<void> {
		const user: AccountUser = this._user!;
		const data: HubData = this._data!;
		this._showMessage("Moving…");
		const open: [ProjectInfo, ProjectInfo] | undefined = projects.find(([from]: [ProjectInfo, ProjectInfo]) => this._isOpen(from));
		let songs: string[];
		try {
			// The editor's song is the latest, but finish saving it so a save doesn't land where the project was.
			if (open != undefined) await this._session.flush();
			songs = await Promise.all(projects.map(([from]: [ProjectInfo, ProjectInfo]) => this._latestSong(from)));
			const versionSongs: Record<string, string>[] = await Promise.all(projects.map(async ([from]: [ProjectInfo, ProjectInfo]) => {
				const loaded: Record<string, string> = {};
				await Promise.all(Object.keys(from.versions).map(async (versionId: string) => { loaded[versionId] = await loadVersionSong(user, from.place, from.id, versionId); }));
				return loaded;
			}));
			const updates: Record<string, unknown> = {};
			projects.forEach(([from, to]: [ProjectInfo, ProjectInfo], index: number) => Object.assign(updates, removeProject(user, from), storeProject(user, to, songs[index], versionSongs[index])));
			for (const [from, to] of folders) {
				updates[placePath(user, from.place) + "folders/" + from.id] = null;
				updates[placePath(user, to.place) + "folders/" + to.id] = { name: to.name, parent: to.parent, order: to.order };
			}
			// Only the account's own projects can be pinned.
			if (projects.some(([from]: [ProjectInfo, ProjectInfo]) => from.place == "" && from.id == data.pinned)) {
				data.pinned = null;
				updates[this._personalPath + "pinned"] = null;
			}
			await updateHub(user, updates);
		} catch (error) {
			this._fail(error);
			return;
		}
		if (open != undefined) {
			const [, to] = open;
			this._session.attach(to.id, to.place, false, songs[projects.indexOf(open)], to.thumbnailSource);
		}
		const movedProjects: ProjectInfo[] = projects.map(([from]: [ProjectInfo, ProjectInfo]) => from);
		const movedFolders: FolderInfo[] = folders.map(([from]: [FolderInfo, FolderInfo]) => from);
		data.projects = data.projects.filter((project: ProjectInfo) => !movedProjects.includes(project)).concat(projects.map(([, to]: [ProjectInfo, ProjectInfo]) => to));
		data.folders = data.folders.filter((folder: FolderInfo) => !movedFolders.includes(folder)).concat(folders.map(([, to]: [FolderInfo, FolderInfo]) => to));
		if (!this._closed) this._render();
	}

	/** Replaces `element` with a text box to change a name. */
	private _editName(element: HTMLElement, value: string, maxLength: number, done: (name: string) => void): void {
		const box: HTMLInputElement = input({ type: "text", class: "hubNameInput", value, maxlength: String(maxLength) });
		// Otherwise selecting text would drag the card.
		const card: HTMLElement | null = element.closest<HTMLElement>("[draggable]");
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
		this._editName(title, project.title, maxTitleLength, async (name: string) => {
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

	/** Copies a project next to it, or into the account's own projects if it's in a folder the account can only view. */
	private async _copyProject(project: ProjectInfo): Promise<void> {
		const user: AccountUser = this._user!;
		const canEdit: boolean = this._canEdit(project.place);
		const place: string = canEdit ? project.place : "";
		try {
			const song: Song = new Song(await this._latestSong(project));
			song.title = (project.title + " copy").slice(0, maxTitleLength);
			const copy: ProjectInfo = await createProject(user, place, song.toBase64String(), canEdit ? project.folder : "", project.order, canEdit && project.template, project.thumbnailSource);
			if (this._closed) return;
			let projects: ProjectInfo[];
			if (canEdit) {
				projects = this._siblingsOf(project);
				projects.splice(projects.indexOf(project) + 1, 0, copy);
			} else {
				// Show it first among the account's own projects.
				projects = [copy, ...this._projectsIn(topLevel)];
				this._location = topLevel;
			}
			this._data!.projects.push(copy);
			await this._save(this._renumber(projects));
		} catch (error) {
			this._fail(error);
		}
	}

	private _togglePin(project: ProjectInfo): void {
		const data: HubData = this._data!;
		data.pinned = data.pinned == project.id ? null : project.id;
		this._save({ [this._personalPath + "pinned"]: data.pinned });
	}

	/** Drops deleted projects from the hub, unpinning them and no longer saving the song in the editor to them. */
	private _forgetProjects(projects: ProjectInfo[], updates: Record<string, unknown>): void {
		const data: HubData = this._data!;
		for (const project of projects) {
			if (project.place == "" && data.pinned == project.id) {
				data.pinned = null;
				updates[this._personalPath + "pinned"] = null;
			}
			// The song stays in the editor, but edits to it aren't saved anymore.
			if (this._session.projectId == project.id && this._session.place == project.place) this._session.close();
		}
		data.projects = data.projects.filter((project: ProjectInfo) => !projects.includes(project));
	}

	private _deleteProject(project: ProjectInfo): void {
		if (!window.confirm("Delete \"" + project.title + "\"? This can't be undone.")) return;
		const updates: Record<string, unknown> = removeProject(this._user!, project);
		this._forgetProjects([project], updates);
		this._save(updates);
	}

	/** Saves a project's song as a .json file, like File > Export does. */
	private async _downloadProject(project: ProjectInfo): Promise<void> {
		try {
			const song: Song = new Song(await this._latestSong(project));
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

	/** Files can be imported into the folder being shown, unless the account can only view it. */
	private get _canImport(): boolean {
		return this._data != null && this._canEdit(this._location.place);
	}

	private _whenFilesDraggedOver = (event: DragEvent): void => {
		if (!event.dataTransfer!.types.includes("Files")) return;
		// Otherwise the browser leaves the page to show the file.
		event.preventDefault();
		event.dataTransfer!.dropEffect = this._canImport ? "copy" : "none";
		this.container.classList.toggle("fileDrop", this._canImport);
	}

	private _whenFilesDragLeft = (event: DragEvent): void => {
		if (!this.container.contains(event.relatedTarget as Node | null)) this.container.classList.remove("fileDrop");
	}

	private _whenFilesDropped = (event: DragEvent): void => {
		if (!event.dataTransfer!.types.includes("Files")) return;
		event.preventDefault();
		this.container.classList.remove("fileDrop");
		if (this._canImport) this._importFiles(Array.from(event.dataTransfer!.files));
	}

	/** Makes a project from each .json song, like File > Import does, first in the folder being shown. */
	private async _importFiles(files: File[]): Promise<void> {
		if (this._data == null || files.length == 0) return;
		const user: AccountUser = this._user!;
		const { place, folder } = this._location;
		const projects: ProjectInfo[] = this._projectsIn(this._location);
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
				const project: ProjectInfo = await createProject(user, place, song.toBase64String(), folder, firstOrder + index, false, defaultThumbnailSource);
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
		const { place, folder } = this._location;
		const projects: ProjectInfo[] = this._projectsIn(this._location);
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
				project = await createProject(user, place, song, folder, order, false, thumbnailSource);
				// Keep saving the song in the editor to its new project.
				this._session.attach(project.id, place, false, song, thumbnailSource);
			} else if (choice == "blank") {
				const song: Song = new Song();
				setDefaultInstruments(song);
				song.scale = this._doc.prefs.defaultScale;
				project = await createProject(user, place, song.toBase64String(), folder, order, false, defaultThumbnailSource);
			} else {
				const template: ProjectInfo = this._data!.projects.find((project: ProjectInfo) => project.id == choice)!;
				project = await createProject(user, place, await this._latestSong(template), folder, order, false, template.thumbnailSource);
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
		if (this._isOpen(project)) {
			this._close();
			return;
		}
		const canEdit: boolean = this._canEdit(project.place);
		this._showMessage("Opening " + project.title + "…");
		try {
			// Finish saving the song being replaced while downloading the new one.
			const [, song] = await Promise.all([this._session.flush(), this._loadSong(project)]);
			if (this._closed) return;
			this._session.open(project.id, project.place, !canEdit, song, project.thumbnailSource);
			// Projects saved before thumbnails showed patterns get one right away.
			if (project.thumbnail == "" && canEdit) this._session.setThumbnailSource(project.thumbnailSource);
		} catch (error) {
			this._fail(error);
		}
	}

	private _loadSong(project: ProjectInfo): Promise<string> {
		let load: Promise<string> | undefined = this._songLoads[project.id];
		if (load == undefined) {
			load = loadProjectSong(this._user!, project.place, project.id);
			this._songLoads[project.id] = load;
			// Try again next time. Opening the project reports the error.
			load.catch(() => delete this._songLoads[project.id]);
		}
		return load;
	}

	private _createFolder = (): void => {
		const { place, folder: parent } = this._location;
		const folder: FolderInfo = { id: newId(), place, name: "New folder", parent, order: this._folderItemsIn(this._location).length };
		this._data!.folders.push(folder);
		this._search.value = "";
		this._error = "";
		this._save({ [placePath(this._user!, place) + "folders/" + folder.id]: { name: folder.name, parent, order: folder.order } });
		this._renameFolder(folder);
	}

	private _renameFolder(folder: FolderInfo): void {
		this._editName(this._folderLabels[folder.id], folder.name, maxFolderNameLength, (name: string) => {
			folder.name = name;
			this._save({ [placePath(this._user!, folder.place) + "folders/" + folder.id + "/name"]: name });
		});
	}

	/** Deletes a folder with everything in it, except shared folders, which move to the top level. */
	private _deleteFolder(folder: FolderInfo): void {
		const data: HubData = this._data!;
		const folders: FolderInfo[] = data.folders.filter((other: FolderInfo) => other.place == folder.place && this._isWithin(folder.place, other.id, folder.id));
		const projects: ProjectInfo[] = data.projects.filter((project: ProjectInfo) => project.place == folder.place && !project.template && this._isWithin(folder.place, this._existingFolder(folder.place, project.folder), folder.id));
		const contents: string = projects.length == 0 ? "" : projects.length == 1 ? " and the song in it" : " and the " + projects.length + " songs in it";
		if (!window.confirm("Delete the folder \"" + folder.name + "\"" + contents + "? This can't be undone.")) return;
		const user: AccountUser = this._user!;
		const updates: Record<string, unknown> = {};
		for (const other of folders) updates[placePath(user, other.place) + "folders/" + other.id] = null;
		for (const project of projects) Object.assign(updates, removeProject(user, project));
		for (const shared of data.shared) {
			if (folder.place != "" || !this._isWithin("", this._existingFolder("", shared.parent), folder.id)) continue;
			shared.parent = "";
			updates[this._personalPath + "shared/" + shared.id + "/parent"] = "";
		}
		this._forgetProjects(projects, updates);
		data.folders = data.folders.filter((other: FolderInfo) => !folders.includes(other));
		this._save(updates);
	}

	private _createSharedFolder = (): void => {
		const user: AccountUser = this._user!;
		const id: string = newId();
		const shared: SharedFolderInfo = {
			id, place: sharedPlace(id), name: "New shared folder", parent: this._location.folder, order: this._folderItemsIn(this._location).length, role: "owner",
			members: [{ uid: user.uid, ...describeMember(user, "owner") }],
			link: newId(), linkRole: "editor", invited: [],
		};
		this._data!.shared.push(shared);
		this._search.value = "";
		this._error = "";
		this._save({
			["shared/" + id + "/info"]: { name: shared.name, created: Date.now() },
			["shared/" + id + "/members/" + user.uid]: describeMember(user, "owner"),
			["shared/" + id + "/link"]: shared.link,
			["links/" + shared.link]: { folder: id, role: shared.linkRole },
			[this._personalPath + "shared/" + id]: { parent: shared.parent, order: shared.order },
		});
		this._renameShared(shared);
	}

	private _renameShared(shared: SharedFolderInfo): void {
		this._editName(this._folderLabels[shared.id], shared.name, maxFolderNameLength, (name: string) => {
			shared.name = name;
			this._save({ ["shared/" + shared.id + "/info/name"]: name });
		});
	}

	/** Deletes a shared folder and everything in it, for everyone. */
	private _deleteShared(shared: SharedFolderInfo): void {
		if (!window.confirm("Delete the shared folder \"" + shared.name + "\" and everything in it, for everyone in it? This can't be undone.")) return;
		const updates: Record<string, unknown> = {
			["shared/" + shared.id]: null,
			["links/" + shared.link]: null,
			[this._personalPath + "shared/" + shared.id]: null,
		};
		for (const invited of shared.invited) updates["invites/" + invited.key + "/" + shared.id] = null;
		this._forgetShared(shared, updates);
		this._save(updates);
	}

	private _leaveShared(shared: SharedFolderInfo): void {
		if (!window.confirm("Leave \"" + shared.name + "\"? You'll need a new invitation to get back in.")) return;
		const updates: Record<string, unknown> = {
			["shared/" + shared.id + "/members/" + this._user!.uid]: null,
			[this._personalPath + "shared/" + shared.id]: null,
		};
		this._forgetShared(shared, updates);
		this._save(updates);
	}

	/** Drops a shared folder the account isn't in anymore from the hub. */
	private _forgetShared(shared: SharedFolderInfo, updates: Record<string, unknown>): void {
		const data: HubData = this._data!;
		this._forgetProjects(data.projects.filter((project: ProjectInfo) => project.place == shared.place), updates);
		data.folders = data.folders.filter((folder: FolderInfo) => folder.place != shared.place);
		data.shared = data.shared.filter((other: SharedFolderInfo) => other != shared);
	}

	/** Joins the shared folder of an invite link, and shows it. */
	private async _join(code: string): Promise<void> {
		const user: AccountUser = this._user!;
		this._showMessage("Joining the shared folder…");
		try {
			const link: SharedLink | null = await findSharedLink(user, code);
			if (link == null) throw new Error("This invite link doesn't work anymore. Ask for a new one.");
			if (!this._data!.shared.some((shared: SharedFolderInfo) => shared.id == link.folder)) {
				await updateHub(user, {
					["shared/" + link.folder + "/members/" + user.uid]: describeMember(user, link.role),
					// The database rules check that the account was given this link.
					[this._personalPath + "shared/" + link.folder]: { parent: "", code },
				});
				this._data = await loadHub(user);
			}
			this._location = { place: sharedPlace(link.folder), folder: "" };
		} catch (error) {
			console.error(error);
			this._error = "Couldn't join the shared folder: " + describeError(error);
		}
		if (!this._closed) this._render();
	}

	private async _acceptInvite(invite: InviteInfo): Promise<void> {
		const user: AccountUser = this._user!;
		const key: string = emailKey(user.email!);
		this._error = "";
		this._showMessage("Joining " + invite.name + "…");
		try {
			await updateHub(user, {
				["shared/" + invite.folder + "/members/" + user.uid]: describeMember(user, invite.role),
				["shared/" + invite.folder + "/invited/" + key]: null,
				["invites/" + key + "/" + invite.folder]: null,
				[this._personalPath + "shared/" + invite.folder]: { parent: "" },
			});
		} catch (error) {
			this._fail(error);
			return;
		}
		this._location = { place: sharedPlace(invite.folder), folder: "" };
		this._load(user);
	}

	private _declineInvite(invite: InviteInfo): void {
		const data: HubData = this._data!;
		const key: string = emailKey(this._user!.email!);
		data.invites = data.invites.filter((other: InviteInfo) => other != invite);
		this._error = "";
		this._save({
			["shared/" + invite.folder + "/invited/" + key]: null,
			["invites/" + key + "/" + invite.folder]: null,
		});
	}

	private _openSharing(shared: SharedFolderInfo): void {
		this._sharing = shared.id;
		this._error = "";
		this._render();
		this._body.querySelector<HTMLElement>(".hubDialog")?.focus();
	}

	private _roleSelect(role: Role): HTMLSelectElement {
		return select(
			option({ value: "editor", selected: role == "editor" }, roleNames.editor),
			option({ value: "viewer", selected: role == "viewer" }, roleNames.viewer),
		);
	}

	/** Who's in a shared folder, and for the owner, ways to invite people and change what they can do. */
	private _sharingDialog(shared: SharedFolderInfo): HTMLDivElement {
		const user: AccountUser = this._user!;
		const isOwner: boolean = shared.role == "owner";
		const dialog: HTMLDivElement = div({ class: "hubDialog", tabindex: "-1" }, div({ class: "hubDialogHeading" }, (isOwner ? "Share " : "People in ") + "\"" + shared.name + "\""));

		if (isOwner) {
			const emailInput: HTMLInputElement = input({ type: "email", class: "hubTextInput", placeholder: "Their Google account's email" });
			const emailRole: HTMLSelectElement = this._roleSelect("editor");
			const inviteButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "Invite");
			const invite = (): void => this._inviteByEmail(shared, emailInput.value, emailRole.value as Role);
			inviteButton.addEventListener("click", invite);
			emailInput.addEventListener("keydown", (event: KeyboardEvent) => {
				if (event.key == "Enter") invite();
			});

			const link: string = makeJoinLink(shared.link);
			const linkInput: HTMLInputElement = input({ type: "text", class: "hubTextInput", readonly: "", value: link });
			const copyButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "Copy link");
			copyButton.addEventListener("click", () => {
				linkInput.select();
				const copied = (): void => {
					copyButton.textContent = "Copied";
					window.setTimeout(() => { copyButton.textContent = "Copy link"; }, 1500);
				};
				if (navigator.clipboard != undefined) {
					navigator.clipboard.writeText(link).then(copied, () => { document.execCommand("copy"); copied(); });
				} else {
					document.execCommand("copy");
					copied();
				}
			});
			linkInput.addEventListener("focus", () => linkInput.select());
			const linkRole: HTMLSelectElement = this._roleSelect(shared.linkRole);
			linkRole.addEventListener("change", () => this._setLinkRole(shared, linkRole.value as Role));
			const resetButton: HTMLButtonElement = button({ class: "hubSmallButton", title: "Makes a new link. The old one stops working, but people who joined with it stay." }, "Reset link");
			resetButton.addEventListener("click", () => this._resetLink(shared));

			dialog.append(
				div({ class: "hubDialogLabel" }, "Invite by email"),
				div({ class: "hubDialogRow" }, emailInput, div({ class: "selectContainer" }, emailRole), inviteButton),
				div({ class: "hubDialogLabel" }, "Or share a link. Anyone signed in who opens it joins."),
				div({ class: "hubDialogRow" }, linkInput, copyButton),
				div({ class: "hubDialogRow" }, span({ class: "hubDim" }, "People joining with it"), div({ class: "selectContainer" }, linkRole), resetButton),
			);
		}

		const list: HTMLDivElement = div({ class: "hubMembers" });
		const members: MemberInfo[] = shared.members.slice().sort((a: MemberInfo, b: MemberInfo) => Number(b.role == "owner") - Number(a.role == "owner") || (a.name || a.email).localeCompare(b.name || b.email));
		for (const member of members) {
			const name: string = (member.name || member.email || "Someone") + (member.uid == user.uid ? " (you)" : "");
			const row: HTMLDivElement = div({ class: "hubMember" }, div({ class: "hubMemberName" }, div(name), member.email == "" || member.name == "" ? "" : div({ class: "hubDim" }, member.email)));
			if (isOwner && member.role != "owner") {
				const roleSelect: HTMLSelectElement = this._roleSelect(member.role);
				roleSelect.addEventListener("change", () => {
					member.role = roleSelect.value as Role;
					this._save({ ["shared/" + shared.id + "/members/" + member.uid + "/role"]: member.role });
				});
				const removeButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "Remove");
				removeButton.addEventListener("click", () => this._removeMember(shared, member));
				row.append(div({ class: "selectContainer" }, roleSelect), removeButton);
			} else {
				row.appendChild(span({ class: "hubDim" }, roleNames[member.role]));
			}
			list.appendChild(row);
		}
		for (const invited of shared.invited) {
			const cancelButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "Cancel");
			cancelButton.addEventListener("click", () => this._cancelInvite(shared, invited));
			// Emails can't contain commas, so this turns the key back into the email.
			list.appendChild(div({ class: "hubMember" },
				div({ class: "hubMemberName" }, div(invited.key.replace(/,/g, ".")), div({ class: "hubDim" }, "Invited, hasn't accepted yet")),
				span({ class: "hubDim" }, roleNames[invited.role]),
				cancelButton,
			));
		}

		const doneButton: HTMLButtonElement = button({ class: "hubSmallButton" }, "Done");
		const close = (): void => {
			this._sharing = null;
			this._error = "";
			this._render();
		};
		doneButton.addEventListener("click", close);
		dialog.append(
			div({ class: "hubDialogLabel" }, "People in this folder"),
			list,
			this._error == "" ? "" : p({ class: "hubError" }, this._error),
			div({ class: "hubDialogButtons" }, doneButton),
		);
		// Keep typing from reaching the editor's shortcuts; Escape closes the dialog rather than the hub.
		dialog.addEventListener("keydown", (event: KeyboardEvent) => {
			event.stopPropagation();
			if (event.key == "Escape") close();
		});
		const backdrop: HTMLDivElement = div({ class: "hubDialogBackdrop" }, dialog);
		backdrop.addEventListener("click", (event: Event) => {
			if (event.target == backdrop) close();
		});
		return backdrop;
	}

	private _inviteByEmail(shared: SharedFolderInfo, email: string, role: Role): void {
		const user: AccountUser = this._user!;
		const trimmed: string = email.trim();
		const key: string = emailKey(trimmed);
		if (!/^[^\s@,]+@[^\s@,]+$/.test(trimmed)) {
			this._error = "That doesn't look like an email address.";
		} else if (shared.members.some((member: MemberInfo) => member.email != "" && emailKey(member.email) == key)) {
			this._error = "They're already in this folder.";
		}
		if (this._error != "") {
			this._render();
			return;
		}
		shared.invited = shared.invited.filter((invited: InvitedInfo) => invited.key != key).concat({ key, role });
		this._save({
			["shared/" + shared.id + "/invited/" + key]: role,
			["invites/" + key + "/" + shared.id]: { name: shared.name, from: user.displayName ?? user.email ?? "Someone", role },
		});
	}

	private _cancelInvite(shared: SharedFolderInfo, invited: InvitedInfo): void {
		shared.invited = shared.invited.filter((other: InvitedInfo) => other != invited);
		this._save({
			["shared/" + shared.id + "/invited/" + invited.key]: null,
			["invites/" + invited.key + "/" + shared.id]: null,
		});
	}

	private _removeMember(shared: SharedFolderInfo, member: MemberInfo): void {
		if (!window.confirm("Remove " + (member.name || member.email || "them") + " from \"" + shared.name + "\"?")) return;
		shared.members = shared.members.filter((other: MemberInfo) => other != member);
		this._save({ ["shared/" + shared.id + "/members/" + member.uid]: null });
	}

	private _setLinkRole(shared: SharedFolderInfo, role: Role): void {
		shared.linkRole = role;
		this._save({ ["links/" + shared.link]: { folder: shared.id, role } });
	}

	/** Replaces the invite link with a new one, so the old one stops working. */
	private _resetLink(shared: SharedFolderInfo): void {
		const old: string = shared.link;
		shared.link = newId();
		this._save({
			["links/" + old]: null,
			["links/" + shared.link]: { folder: shared.id, role: shared.linkRole },
			["shared/" + shared.id + "/link"]: shared.link,
		});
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
		this._location = topLevel;
		this._sharing = null;
		if (!this._closed) this._showSignIn("");
	}
}
