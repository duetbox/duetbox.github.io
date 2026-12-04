// Copyright (c) 2012-2022 John Nesky and contributing authors, distributed under the MIT license, see accompanying the LICENSE.md file.

// DuetBox: keeps track of which song hub project is open, and saves edits to it a moment after
// they stop. A project stays attached to the song it opened: loading another song (a new song,
// an import, a song link, joining someone else's duet) stops saving, and undoing back to the
// project's song resumes it. Projects in shared folders are edited in a duet with everyone who has
// them open (see DuetSession.meet), which keeps the same song, so each of them keeps saving.

import { SongDocument } from "./SongDocument";
import { ChangeSong } from "./changes";
import { AccountUser } from "./Account";
import { ThumbnailSource, defaultThumbnailSource, saveProjectSong } from "./Projects";

export type SaveStatus = "saved" | "saving" | "failed";

/** Survives reloading the page, like the song itself. */
const openProjectKey: string = "duetboxOpenProject";
const autosaveDelay: number = 2000;
/** The document notifies about view changes too, which may keep coming (e.g. while playing); save at least this often. */
const autosaveMaxDelay: number = 10000;

export class ProjectSession {
	private _user: AccountUser | null = null;
	private _projectId: string | null = null;
	/** Where the project is stored, see ProjectInfo.place. */
	private _place: string = "";
	/** Projects in shared folders the account can only view are opened without saving. */
	private _readOnly: boolean = false;
	/** The code of a shared folder's invite link, for the hub to join once it's open and signed in. */
	public pendingJoinCode: string | null = null;
	private _status: SaveStatus = "saved";
	/** Called when the status or open project changes outside of a document update. */
	public onChange: (() => void) | null = null;
	/** The song identity (SongDocument.recoveryUid) the project is attached to. */
	private _songUid: string | null = null;
	/** The song as last saved, or null if it needs saving no matter what. */
	private _savedSong: string | null = null;
	private _timer: number | null = null;
	/** When the oldest change that wasn't saved yet happened. */
	private _changedSince: number | null = null;
	/** The pattern the project's card shows. */
	private _thumbnailSource: ThumbnailSource = defaultThumbnailSource;
	/** Saves run one at a time. */
	private _queue: Promise<void> = Promise.resolve();

	constructor(private readonly _doc: SongDocument) {
		const stored: string | null = window.sessionStorage.getItem(openProjectKey);
		if (stored != null) {
			const [projectId, songUid, channel, pattern, place, readOnly] = stored.split(" ");
			this._projectId = projectId;
			this._songUid = songUid;
			if (pattern != undefined) this._thumbnailSource = { channel: Number(channel), pattern: Number(pattern) };
			// Projects opened before shared folders existed are the account's own.
			this._place = place ?? "";
			this._readOnly = readOnly == "1";
		}
		this._doc.notifier.watch(this._whenDocumentChanged);
		document.addEventListener("visibilitychange", () => {
			if (document.visibilityState == "hidden") this.flush();
		});
	}

	public get user(): AccountUser | null {
		return this._user;
	}

	/** The project the editor saves to, unless another song was loaded since (see active). */
	public get projectId(): string | null {
		return this._projectId;
	}

	/** Where the open project is stored, see ProjectInfo.place. */
	public get place(): string {
		return this._place;
	}

	/** Whether the open project is in a shared folder the account can only view, so edits aren't saved. */
	public get readOnly(): boolean {
		return this._readOnly;
	}

	public get status(): SaveStatus {
		return this._status;
	}

	/** Whether edits are being saved to a project. */
	public get active(): boolean {
		return this._user != null && this._projectId != null && this._doc.recoveryUid == this._songUid;
	}

	public get thumbnailSource(): ThumbnailSource {
		return this._thumbnailSource;
	}

	/** Signing out stops saving to the open project. */
	public setUser(user: AccountUser | null): void {
		this._user = user;
		if (user == null) {
			this.close();
		} else if (this.onChange != null) {
			this.onChange();
		}
	}

	/** Replaces the song in the editor with a project's, and starts saving edits to it unless `readOnly`. */
	public open(projectId: string, place: string, readOnly: boolean, song: string, thumbnailSource: ThumbnailSource): void {
		// When opened from the hub, take the place of its history entry like other prompts that load songs.
		const replace: boolean = this._doc.prompt != null;
		this._doc.prompt = null;
		this._doc.goBackToStart();
		this._doc.record(new ChangeSong(this._doc, song), replace, true);
		// The new song identity is only assigned when the history entry is written.
		this._doc.flushPendingHistory();
		this.attach(projectId, place, readOnly, this._doc.song.toBase64String(), thumbnailSource);
		// The editor only redraws after input events, and the song arrived after a download.
		this._doc.notifier.changed();
		this._doc.notifier.notifyWatchers();
	}

	/** Starts saving the song in the editor to a project, which currently holds `savedSong`. */
	public attach(projectId: string, place: string, readOnly: boolean, savedSong: string, thumbnailSource: ThumbnailSource): void {
		this._cancelTimer();
		this._projectId = projectId;
		this._place = place;
		this._readOnly = readOnly;
		this._songUid = this._doc.recoveryUid;
		this._savedSong = savedSong;
		this._thumbnailSource = thumbnailSource;
		this._remember();
		this._setStatus("saved");
	}

	/** Shows another pattern on the project's card, saving right away. */
	public setThumbnailSource(source: ThumbnailSource): Promise<void> {
		this._thumbnailSource = source;
		this._remember();
		// Save even if the song didn't change.
		this._savedSong = null;
		return this.flush();
	}

	private _remember(): void {
		window.sessionStorage.setItem(openProjectKey, [this._projectId, this._songUid, this._thumbnailSource.channel, this._thumbnailSource.pattern, this._place, this._readOnly ? "1" : "0"].join(" "));
	}

	/** Stops saving to the project, e.g. after it was deleted or the user signed out. */
	public close(): void {
		this._cancelTimer();
		this._projectId = null;
		this._songUid = null;
		window.sessionStorage.removeItem(openProjectKey);
		this._setStatus("saved");
	}

	/** Saves pending edits right away. */
	public flush(): Promise<void> {
		this._cancelTimer();
		this._queue = this._queue.then(this._save);
		return this._queue;
	}

	private _whenDocumentChanged = (): void => {
		if (!this.active || this._readOnly) return;
		const now: number = Date.now();
		if (this._changedSince == null) this._changedSince = now;
		if (this._timer != null) window.clearTimeout(this._timer);
		this._timer = window.setTimeout(() => this.flush(), Math.max(0, Math.min(autosaveDelay, this._changedSince + autosaveMaxDelay - now)));
	}

	private _cancelTimer(): void {
		if (this._timer != null) window.clearTimeout(this._timer);
		this._timer = null;
		this._changedSince = null;
	}

	private _save = async (): Promise<void> => {
		if (!this.active || this._readOnly) return;
		const song: string = this._doc.song.toBase64String();
		if (song == this._savedSong) return;
		const user: AccountUser = this.user!;
		const projectId: string = this.projectId!;
		this._setStatus("saving");
		try {
			await saveProjectSong(user, this._place, projectId, song, this._doc.song, this._thumbnailSource);
		} catch (error) {
			console.error(error);
			if (this.projectId == projectId) this._setStatus("failed");
			return;
		}
		if (this.projectId != projectId) return;
		this._savedSong = song;
		this._setStatus("saved");
	}

	private _setStatus(status: SaveStatus): void {
		this._status = status;
		if (this.onChange != null) this.onChange();
	}
}
