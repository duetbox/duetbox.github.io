// Copyright (c) 2012-2022 John Nesky and contributing authors, distributed under the MIT license, see accompanying the LICENSE.md file.

// DuetBox: storage for the song hub. Each signed-in user has their own part of the Firebase
// Realtime Database, which only they can read or write (see database.rules.json):
//   users/<uid>/projects/<id>  what the hub shows: title, folder, order, thumbnail, ...
//   users/<uid>/songs/<id>     the song itself, only downloaded when the project is opened
//   users/<uid>/folders/<id>   name and order
//   users/<uid>/pinned         the project to open instead of the hub
// Templates are projects marked as templates, listed separately in the hub.

import { Song } from "../synth/synth";
import { AccountUser, databaseUrl } from "./Account";

export interface ProjectInfo {
	readonly id: string;
	title: string;
	/** A folder id, or "" for projects outside any folder. */
	folder: string;
	/** Projects in a folder are shown by increasing order. */
	order: number;
	created: number;
	updated: number;
	template: boolean;
	/** The thumbnail, see describeSong. */
	grid: string;
}

export interface FolderInfo {
	readonly id: string;
	name: string;
	order: number;
}

export interface HubData {
	projects: ProjectInfo[];
	folders: FolderInfo[];
	pinned: string | null;
}

/** Longer songs are squeezed into this many thumbnail columns. */
const thumbnailColumns: number = 32;
const thumbnailRows: number = 16;

/**
 * Summarizes a song for the hub. The thumbnail is "<pitch rows>:<rows>", with one row of 0s and
 * 1s per channel (pitch channels first, then noise channels) marking the bars that have notes.
 */
export function describeSong(song: Song): { title: string, grid: string } {
	const columns: number = Math.min(song.barCount, thumbnailColumns);
	const pitchRows: number = Math.min(song.pitchChannelCount, thumbnailRows);
	const noiseRows: number = Math.min(song.noiseChannelCount, thumbnailRows - pitchRows);
	const rows: string[] = [];
	for (let row: number = 0; row < pitchRows + noiseRows; row++) {
		const channel: number = row < pitchRows ? row : song.pitchChannelCount + row - pitchRows;
		let cells: string = "";
		for (let column: number = 0; column < columns; column++) {
			const end: number = Math.floor((column + 1) * song.barCount / columns);
			let hasNotes: boolean = false;
			for (let bar: number = Math.floor(column * song.barCount / columns); bar < end && !hasNotes; bar++) {
				const pattern = song.getPattern(channel, bar);
				hasNotes = pattern != null && pattern.notes.length > 0;
			}
			cells += hasNotes ? "1" : "0";
		}
		rows.push(cells);
	}
	return { title: song.title, grid: pitchRows + ":" + rows.join("/") };
}

export function newId(): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte: number) => (byte % 36).toString(36)).join("");
}

/** How projects and folders are stored; the database rules only accept these shapes. */
type StoredProject = Omit<ProjectInfo, "id">;
type StoredFolder = Omit<FolderInfo, "id">;

async function request(user: AccountUser, path: string, method: string, body?: unknown): Promise<unknown> {
	const token: string = await user.getIdToken();
	const url: string = databaseUrl + "users/" + user.uid + (path == "" ? "" : "/" + path) + ".json?auth=" + encodeURIComponent(token);
	const response: Response = await fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
	if (!response.ok) throw new Error("The song hub server responded with " + response.status + ".");
	return response.json();
}

/**
 * Applies several changes at once. Keys are paths under the user, like "projects/<id>/title",
 * and null deletes.
 */
export async function updateHub(user: AccountUser, updates: Record<string, unknown>): Promise<void> {
	await request(user, "", "PATCH", updates);
}

export async function loadHub(user: AccountUser): Promise<HubData> {
	const [projectData, folderData, pinned] = await Promise.all([
		request(user, "projects", "GET"),
		request(user, "folders", "GET"),
		request(user, "pinned", "GET"),
	]);
	// Missing nodes come back as null.
	const storedProjects: Record<string, StoredProject> = (projectData ?? {}) as Record<string, StoredProject>;
	const storedFolders: Record<string, StoredFolder> = (folderData ?? {}) as Record<string, StoredFolder>;
	const folders: FolderInfo[] = Object.keys(storedFolders).map((id: string) => ({ id, ...storedFolders[id] }));
	const projects: ProjectInfo[] = Object.keys(storedProjects).map((id: string) => ({ id, ...storedProjects[id] }));
	return { projects, folders, pinned: typeof pinned == "string" ? pinned : null };
}

export async function getPinnedProjectId(user: AccountUser): Promise<string | null> {
	const pinned: unknown = await request(user, "pinned", "GET");
	return typeof pinned == "string" ? pinned : null;
}

export async function loadProjectSong(user: AccountUser, id: string): Promise<string> {
	const song: unknown = await request(user, "songs/" + id, "GET");
	if (typeof song != "string") throw new Error("This project doesn't exist anymore.");
	return song;
}

/** Saves a new project, using the title inside the song. */
export async function createProject(user: AccountUser, song: string, folder: string, order: number, template: boolean): Promise<ProjectInfo> {
	const { title, grid } = describeSong(new Song(song));
	const now: number = Date.now();
	const project: ProjectInfo = { id: newId(), title, folder, order, created: now, updated: now, template, grid };
	const { id, ...fields } = project;
	await updateHub(user, { ["projects/" + id]: fields, ["songs/" + id]: song });
	return project;
}

/** Saves a project's song, along with what the hub shows about it. `parsed` is the same song. */
export async function saveProjectSong(user: AccountUser, id: string, song: string, parsed: Song): Promise<void> {
	const { title, grid } = describeSong(parsed);
	await updateHub(user, {
		["songs/" + id]: song,
		["projects/" + id + "/title"]: title,
		["projects/" + id + "/grid"]: grid,
		["projects/" + id + "/updated"]: Date.now(),
	});
}

/** Copies a project's song with a different title, as a new project or template. */
export async function copyProject(user: AccountUser, project: ProjectInfo, title: string, folder: string, order: number, template: boolean): Promise<ProjectInfo> {
	const song: Song = new Song(await loadProjectSong(user, project.id));
	song.title = title;
	return createProject(user, song.toBase64String(), folder, order, template);
}

/** Renames a project that isn't open, changing the title saved in the song too. */
export async function renameProject(user: AccountUser, project: ProjectInfo, title: string): Promise<void> {
	const song: Song = new Song(await loadProjectSong(user, project.id));
	song.title = title;
	await saveProjectSong(user, project.id, song.toBase64String(), song);
}
