// Copyright (c) 2012-2022 John Nesky and contributing authors, distributed under the MIT license, see accompanying the LICENSE.md file.

// DuetBox: storage for the song hub. Each signed-in user has their own part of the Firebase
// Realtime Database, which only they can read or write (see database.rules.json):
//   users/<uid>/projects/<id>  what the hub shows: title, folder, order, thumbnail, ...
//   users/<uid>/songs/<id>     the song itself, only downloaded when the project is opened
//   users/<uid>/folders/<id>   name and order
//   users/<uid>/pinned         the project to open instead of the hub
// Templates are projects marked as templates, listed separately in the hub.

import { Config } from "../synth/SynthConfig";
import { NotePin, Pattern, Song } from "../synth/synth";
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
	/** The pattern shown on the project's card, which can be changed from the track editor. */
	thumbnailSource: ThumbnailSource;
	/** A drawing of that pattern, see describeThumbnail. */
	thumbnail: string;
}

export interface ThumbnailSource {
	readonly channel: number;
	/** The pattern's number as shown in the track editor, counting from 1. */
	readonly pattern: number;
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

export const defaultThumbnailSource: ThumbnailSource = { channel: 0, pattern: 1 };

/**
 * Draws a pattern for the hub, as "<kind><color>:<length>:<segments>". The kind is "p" (pitch),
 * "n" (noise) or "m" (mod) and the color is the channel's number among channels of its kind.
 * Segments are "<start>,<end>,<pitch at start>,<pitch at end>" in parts of a beat, separated by
 * ";", one for each stretch of a note between two of its pins, so pitch bends show.
 */
export function describeThumbnail(song: Song, source: ThumbnailSource): string {
	const channel: number = Math.min(source.channel, song.getChannelCount() - 1);
	const kind: string = song.getChannelIsMod(channel) ? "m" : song.getChannelIsNoise(channel) ? "n" : "p";
	const color: number = kind == "p" ? channel : kind == "n" ? channel - song.pitchChannelCount : channel - song.pitchChannelCount - song.noiseChannelCount;
	const segments: string[] = [];
	const pattern: Pattern | undefined = song.channels[channel].patterns[source.pattern - 1];
	for (const note of pattern?.notes ?? []) {
		for (const pitch of note.pitches) {
			for (let pin: number = 1; pin < note.pins.length; pin++) {
				const from: NotePin = note.pins[pin - 1];
				const to: NotePin = note.pins[pin];
				if (to.time == from.time) continue;
				segments.push([note.start + from.time, note.start + to.time, pitch + from.interval, pitch + to.interval].join(","));
			}
		}
	}
	return kind + color + ":" + (song.beatsPerBar * Config.partsPerBeat) + ":" + segments.join(";");
}

export function newId(): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte: number) => (byte % 36).toString(36)).join("");
}

/** How projects and folders are stored; the database rules only accept these shapes. */
type StoredProject = Omit<ProjectInfo, "id">;
/** Projects saved before thumbnails showed patterns don't have one until they're saved again. */
type LoadedProject = Omit<StoredProject, "thumbnailSource" | "thumbnail"> & Partial<Pick<StoredProject, "thumbnailSource" | "thumbnail">>;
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
	const storedProjects: Record<string, LoadedProject> = (projectData ?? {}) as Record<string, LoadedProject>;
	const storedFolders: Record<string, StoredFolder> = (folderData ?? {}) as Record<string, StoredFolder>;
	const folders: FolderInfo[] = Object.keys(storedFolders).map((id: string) => ({ id, ...storedFolders[id] }));
	const projects: ProjectInfo[] = Object.keys(storedProjects).map((id: string) => {
		const { title, folder, order, created, updated, template, thumbnailSource, thumbnail } = storedProjects[id];
		return { id, title, folder, order, created, updated, template, thumbnailSource: thumbnailSource ?? defaultThumbnailSource, thumbnail: thumbnail ?? "" };
	});
	return { projects, folders, pinned: typeof pinned == "string" ? pinned : null };
}

export async function getPinnedProjectId(user: AccountUser): Promise<string | null> {
	const pinned: unknown = await request(user, "pinned", "GET");
	return typeof pinned == "string" ? pinned : null;
}

/** Reads which pattern a project shows on its card. */
export async function loadThumbnailSource(user: AccountUser, id: string): Promise<ThumbnailSource> {
	const project: unknown = await request(user, "projects/" + id, "GET");
	return (project as LoadedProject | null)?.thumbnailSource ?? defaultThumbnailSource;
}

export async function loadProjectSong(user: AccountUser, id: string): Promise<string> {
	const song: unknown = await request(user, "songs/" + id, "GET");
	if (typeof song != "string") throw new Error("This project doesn't exist anymore.");
	return song;
}

/** Saves a new project, using the title inside the song. */
export async function createProject(user: AccountUser, song: string, folder: string, order: number, template: boolean, thumbnailSource: ThumbnailSource): Promise<ProjectInfo> {
	const parsed: Song = new Song(song);
	const now: number = Date.now();
	const project: ProjectInfo = { id: newId(), title: parsed.title, folder, order, created: now, updated: now, template, thumbnailSource, thumbnail: describeThumbnail(parsed, thumbnailSource) };
	const { id, ...fields } = project;
	await updateHub(user, { ["projects/" + id]: fields, ["songs/" + id]: song });
	return project;
}

/** Saves a project's song, along with what the hub shows about it. `parsed` is the same song. */
export async function saveProjectSong(user: AccountUser, id: string, song: string, parsed: Song, thumbnailSource: ThumbnailSource): Promise<void> {
	await updateHub(user, {
		["songs/" + id]: song,
		["projects/" + id + "/title"]: parsed.title,
		["projects/" + id + "/thumbnailSource"]: thumbnailSource,
		["projects/" + id + "/thumbnail"]: describeThumbnail(parsed, thumbnailSource),
		// Drawn as a grid of bars before thumbnails showed patterns.
		["projects/" + id + "/grid"]: null,
		["projects/" + id + "/updated"]: Date.now(),
	});
}

/** Copies a project's song with a different title, as a new project or template. */
export async function copyProject(user: AccountUser, project: ProjectInfo, title: string, folder: string, order: number, template: boolean): Promise<ProjectInfo> {
	const song: Song = new Song(await loadProjectSong(user, project.id));
	song.title = title;
	return createProject(user, song.toBase64String(), folder, order, template, project.thumbnailSource);
}

/** Renames a project that isn't open, changing the title saved in the song too. */
export async function renameProject(user: AccountUser, project: ProjectInfo, title: string): Promise<void> {
	const song: Song = new Song(await loadProjectSong(user, project.id));
	song.title = title;
	await saveProjectSong(user, project.id, song.toBase64String(), song, project.thumbnailSource);
}
