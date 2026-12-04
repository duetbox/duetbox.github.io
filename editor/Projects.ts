// Copyright (c) 2012-2022 John Nesky and contributing authors, distributed under the MIT license, see accompanying the LICENSE.md file.

// DuetBox: storage for the song hub, in the Firebase Realtime Database (see database.rules.json).
// Each signed-in user has their own part, which only they can read or write:
//   users/<uid>/projects/<id>  what the hub shows: title, folder, order, thumbnail, ...
//   users/<uid>/songs/<id>     the song itself, only downloaded when the project is opened
//   users/<uid>/songs/<id>-<v> the song as it was when version <v> of the project was saved
//   users/<uid>/folders/<id>   name, and the folder it's in ("" for the top level)
//   users/<uid>/shared/<id>    a shared folder they're in, and which of their folders shows it
//   users/<uid>/pinned         the project to open instead of the hub
// Shared folders keep projects, songs and folders the same way, readable by their members and
// writable by the owner and editors:
//   shared/<id>/info           name
//   shared/<id>/members/<uid>  role ("owner", "editor" or "viewer"), name and email
//   shared/<id>/link           the code of its invite link (owner only)
//   shared/<id>/invited/<key>  the role of someone invited by email, see emailKey (owner only)
//   links/<code>               the folder an invite link joins, and as what
//   invites/<key>/<id>         an email invitation, readable by the account with that email
// Templates are projects marked as templates, listed separately in the hub.

import { Config } from "../synth/SynthConfig";
import { NotePin, Pattern, Song } from "../synth/synth";
import { AccountUser, databaseUrl } from "./Account";

export interface ProjectInfo {
	readonly id: string;
	/** Where it's stored: "" for the account's own songs, or a shared folder's place. See placePath. */
	readonly place: string;
	title: string;
	/** A folder id in the same place, or "" for projects outside any folder. */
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
	/** Saved versions of the song, by id; their songs are stored next to the project's, see versionSongKey. */
	versions: Record<string, ProjectVersion>;
}

export interface ProjectVersion {
	/** The song's title when the version was saved. */
	readonly title: string;
	readonly created: number;
}

export interface ThumbnailSource {
	readonly channel: number;
	/** The pattern's number as shown in the track editor, counting from 1. */
	readonly pattern: number;
}

export interface FolderInfo {
	readonly id: string;
	/** Where it's stored, like ProjectInfo.place. */
	readonly place: string;
	name: string;
	/** The folder it's in, in the same place, or "" for the top level. */
	parent: string;
	/** Its position among the folders next to it. */
	order: number;
}

export type Role = "owner" | "editor" | "viewer";

export interface MemberInfo {
	readonly uid: string;
	role: Role;
	readonly name: string;
	readonly email: string;
}

/** Someone invited by email who didn't accept yet. */
export interface InvitedInfo {
	/** See emailKey. */
	readonly key: string;
	readonly role: Role;
}

/** A folder shared between accounts, whose projects and folders are stored at its place. */
export interface SharedFolderInfo {
	readonly id: string;
	readonly place: string;
	name: string;
	/** The account's own folder that shows it, or "" for the top level. Each member chooses their own. */
	parent: string;
	/** Its position among the folders next to it, also chosen by each member. */
	order: number;
	role: Role;
	members: MemberInfo[];
	/** The code of the invite link. Only the owner sees it and the fields below. */
	link: string;
	/** What people joining with the link can do. */
	linkRole: Role;
	invited: InvitedInfo[];
}

/** An invitation by email to join a shared folder. */
export interface InviteInfo {
	readonly folder: string;
	readonly name: string;
	/** Who sent it. */
	readonly from: string;
	readonly role: Role;
}

export interface SharedLink {
	readonly folder: string;
	readonly role: Role;
}

export interface HubData {
	projects: ProjectInfo[];
	folders: FolderInfo[];
	shared: SharedFolderInfo[];
	/** Invitations to folders the account isn't in yet. */
	invites: InviteInfo[];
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
type StoredProject = Omit<ProjectInfo, "id" | "place">;
/** Projects saved before thumbnails showed patterns don't have one until they're saved again; projects without versions have none stored. */
type LoadedProject = Omit<StoredProject, "thumbnailSource" | "thumbnail" | "versions"> & Partial<Pick<StoredProject, "thumbnailSource" | "thumbnail" | "versions">>;
/** Folders made before folders could be nested have no parent, and ones made before they could be reordered have no order. */
type StoredFolder = Omit<FolderInfo, "id" | "place" | "parent" | "order"> & Partial<Pick<FolderInfo, "parent" | "order">>;
/** A shared folder in an account's own part. `code` is the invite link it was joined with, which the database rules check. */
type StoredSharedReference = { parent: string, order?: number, code?: string };
type StoredMember = Omit<MemberInfo, "uid">;
type StoredInvite = Omit<InviteInfo, "folder">;

const joinParam: string = "join";
const linkCodePattern: RegExp = /^[0-9a-z]{12}$/;

/** A request the server refused; 401 means the database rules didn't allow it. */
class ServerError extends Error {
	constructor(public readonly status: number) {
		super("The song hub server responded with " + status + ".");
	}
}

/** `path` is from the top of the database, "" for the top itself. */
async function request(user: AccountUser, path: string, method: string, body?: unknown): Promise<unknown> {
	const token: string = await user.getIdToken();
	const url: string = databaseUrl + path + ".json?auth=" + encodeURIComponent(token);
	const response: Response = await fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
	if (!response.ok) throw new ServerError(response.status);
	return response.json();
}

/** The database path of a place, ending in "/". */
export function placePath(user: AccountUser, place: string): string {
	return place == "" ? "users/" + user.uid + "/" : place;
}

export function sharedPlace(folderId: string): string {
	return "shared/" + folderId + "/";
}

/** Emails as database keys, which can't contain "."; the database rules make the same key from the account's email. */
export function emailKey(email: string): string {
	return email.toLowerCase().replace(/\./g, ",");
}

/** How the account is listed among a shared folder's members. */
export function describeMember(user: AccountUser, role: Role): StoredMember {
	return { role, name: user.displayName ?? "", email: user.email ?? "" };
}

export function makeJoinLink(code: string): string {
	return location.origin + location.pathname + "?" + joinParam + "=" + code;
}

/** Reads the code of a shared folder's invite link from the page's address, removing it so reloading doesn't use it again. */
export function takeJoinCodeFromUrl(): string | null {
	const params: URLSearchParams = new URLSearchParams(location.search);
	const code: string | null = params.get(joinParam);
	if (code == null) return null;
	params.delete(joinParam);
	const search: string = params.toString();
	window.history.replaceState(window.history.state, "", location.pathname + (search ? "?" + search : "") + location.hash);
	return linkCodePattern.test(code) ? code : null;
}

/**
 * Applies several changes at once. Keys are paths from the top of the database, like
 * placePath(user, place) + "projects/<id>/title", and null deletes.
 */
export async function updateHub(user: AccountUser, updates: Record<string, unknown>): Promise<void> {
	await request(user, "", "PATCH", updates);
}

function readProjects(place: string, data: unknown): ProjectInfo[] {
	// Missing nodes come back as null.
	const stored: Record<string, LoadedProject> = (data ?? {}) as Record<string, LoadedProject>;
	return Object.keys(stored).map((id: string) => {
		const { title, folder, order, created, updated, template, thumbnailSource, thumbnail, versions } = stored[id];
		return { id, place, title, folder, order, created, updated, template, thumbnailSource: thumbnailSource ?? defaultThumbnailSource, thumbnail: thumbnail ?? "", versions: versions ?? {} };
	});
}

function readFolders(place: string, data: unknown): FolderInfo[] {
	const stored: Record<string, StoredFolder> = (data ?? {}) as Record<string, StoredFolder>;
	return Object.keys(stored).map((id: string) => ({ id, place, name: stored[id].name, parent: stored[id].parent ?? "", order: stored[id].order ?? 0 }));
}

export async function loadHub(user: AccountUser): Promise<HubData> {
	const personal: string = placePath(user, "");
	const [projectData, folderData, pinned, referenceData, inviteData] = await Promise.all([
		request(user, personal + "projects", "GET"),
		request(user, personal + "folders", "GET"),
		request(user, personal + "pinned", "GET"),
		request(user, personal + "shared", "GET"),
		user.email == null ? null : request(user, "invites/" + emailKey(user.email), "GET"),
	]);
	const data: HubData = { projects: readProjects("", projectData), folders: readFolders("", folderData), shared: [], invites: [], pinned: typeof pinned == "string" ? pinned : null };
	const references: Record<string, StoredSharedReference> = (referenceData ?? {}) as Record<string, StoredSharedReference>;
	await Promise.all(Object.keys(references).map((id: string) => loadSharedFolder(user, id, references[id], data)));
	const invites: Record<string, StoredInvite> = (inviteData ?? {}) as Record<string, StoredInvite>;
	for (const folder of Object.keys(invites)) {
		// E.g. invited by email, but joined with the link.
		if (data.shared.some((shared: SharedFolderInfo) => shared.id == folder)) continue;
		data.invites.push({ folder, ...invites[folder] });
	}
	return data;
}

/** Adds a shared folder and what's in it to `data`, or forgets the folder if the account was removed from it or it was deleted. */
async function loadSharedFolder(user: AccountUser, id: string, reference: StoredSharedReference, data: HubData): Promise<void> {
	const place: string = sharedPlace(id);
	let loaded: unknown[];
	try {
		loaded = await Promise.all([
			request(user, place + "info/name", "GET"),
			request(user, place + "members", "GET"),
			request(user, place + "projects", "GET"),
			request(user, place + "folders", "GET"),
		]);
	} catch (error) {
		if (!(error instanceof ServerError && error.status == 401)) throw error;
		await updateHub(user, { [placePath(user, "") + "shared/" + id]: null });
		return;
	}
	const [name, memberData, projectData, folderData] = loaded;
	const members: Record<string, StoredMember> = memberData as Record<string, StoredMember>;
	const folder: SharedFolderInfo = {
		id, place, name: String(name), parent: reference.parent, order: reference.order ?? 0,
		role: members[user.uid].role,
		members: Object.keys(members).map((uid: string) => ({ uid, ...members[uid] })),
		link: "", linkRole: "viewer", invited: [],
	};
	if (folder.role == "owner") {
		const [link, invitedData] = await Promise.all([request(user, place + "link", "GET"), request(user, place + "invited", "GET")]);
		if (typeof link == "string") {
			folder.link = link;
			folder.linkRole = ((await request(user, "links/" + link, "GET")) as SharedLink | null)?.role ?? "viewer";
		}
		const invited: Record<string, Role> = (invitedData ?? {}) as Record<string, Role>;
		folder.invited = Object.keys(invited).map((key: string) => ({ key, role: invited[key] }));
	}
	data.shared.push(folder);
	data.projects.push(...readProjects(place, projectData));
	data.folders.push(...readFolders(place, folderData));
}

/** Looks up an invite link's code, returning null if the link was reset or its folder deleted. */
export async function findSharedLink(user: AccountUser, code: string): Promise<SharedLink | null> {
	return (await request(user, "links/" + code, "GET")) as SharedLink | null;
}

export async function getPinnedProjectId(user: AccountUser): Promise<string | null> {
	const pinned: unknown = await request(user, placePath(user, "") + "pinned", "GET");
	return typeof pinned == "string" ? pinned : null;
}

/** Reads which pattern a project shows on its card. */
export async function loadThumbnailSource(user: AccountUser, place: string, id: string): Promise<ThumbnailSource> {
	const project: unknown = await request(user, placePath(user, place) + "projects/" + id, "GET");
	return (project as LoadedProject | null)?.thumbnailSource ?? defaultThumbnailSource;
}

export async function loadProjectSong(user: AccountUser, place: string, id: string): Promise<string> {
	const song: unknown = await request(user, placePath(user, place) + "songs/" + id, "GET");
	if (typeof song != "string") throw new Error("This project doesn't exist anymore.");
	return song;
}

function versionSongKey(id: string, versionId: string): string {
	return id + "-" + versionId;
}

/** The changes that store a project, its song and its versions' songs, e.g. to move it to another place along with removeProject. */
export function storeProject(user: AccountUser, project: ProjectInfo, song: string, versionSongs: Record<string, string>): Record<string, unknown> {
	const { id, place, ...fields } = project;
	const path: string = placePath(user, place);
	const stored: StoredProject = fields;
	const updates: Record<string, unknown> = { [path + "projects/" + id]: stored, [path + "songs/" + id]: song };
	for (const versionId of Object.keys(project.versions)) updates[path + "songs/" + versionSongKey(id, versionId)] = versionSongs[versionId];
	return updates;
}

/** The changes that delete a project, its song and its versions. */
export function removeProject(user: AccountUser, project: ProjectInfo): Record<string, unknown> {
	const path: string = placePath(user, project.place);
	const updates: Record<string, unknown> = { [path + "projects/" + project.id]: null, [path + "songs/" + project.id]: null };
	for (const versionId of Object.keys(project.versions)) updates[path + "songs/" + versionSongKey(project.id, versionId)] = null;
	return updates;
}

/** Saves a new project, using the title inside the song. */
export async function createProject(user: AccountUser, place: string, song: string, folder: string, order: number, template: boolean, thumbnailSource: ThumbnailSource): Promise<ProjectInfo> {
	const parsed: Song = new Song(song);
	const now: number = Date.now();
	const project: ProjectInfo = { id: newId(), place, title: parsed.title, folder, order, created: now, updated: now, template, thumbnailSource, thumbnail: describeThumbnail(parsed, thumbnailSource), versions: {} };
	await updateHub(user, storeProject(user, project, song, {}));
	return project;
}

export async function loadProjectVersions(user: AccountUser, place: string, id: string): Promise<Record<string, ProjectVersion>> {
	// Missing nodes come back as null.
	return (await request(user, placePath(user, place) + "projects/" + id + "/versions", "GET") ?? {}) as Record<string, ProjectVersion>;
}

export async function loadVersionSong(user: AccountUser, place: string, id: string, versionId: string): Promise<string> {
	const song: unknown = await request(user, placePath(user, place) + "songs/" + versionSongKey(id, versionId), "GET");
	if (typeof song != "string") throw new Error("This version doesn't exist anymore.");
	return song;
}

/** Saves the song as a new version of the project, and returns the version's id. */
export async function saveProjectVersion(user: AccountUser, place: string, id: string, song: string, title: string): Promise<[string, ProjectVersion]> {
	const path: string = placePath(user, place);
	const versionId: string = newId();
	const version: ProjectVersion = { title, created: Date.now() };
	await updateHub(user, { [path + "songs/" + versionSongKey(id, versionId)]: song, [path + "projects/" + id + "/versions/" + versionId]: version });
	return [versionId, version];
}

/** Saves a project's song, along with what the hub shows about it. `parsed` is the same song. */
export async function saveProjectSong(user: AccountUser, place: string, id: string, song: string, parsed: Song, thumbnailSource: ThumbnailSource): Promise<void> {
	const path: string = placePath(user, place);
	const project: string = path + "projects/" + id + "/";
	await updateHub(user, {
		[path + "songs/" + id]: song,
		[project + "title"]: parsed.title,
		[project + "thumbnailSource"]: thumbnailSource,
		[project + "thumbnail"]: describeThumbnail(parsed, thumbnailSource),
		// Drawn as a grid of bars before thumbnails showed patterns.
		[project + "grid"]: null,
		[project + "updated"]: Date.now(),
	});
}

/** Renames a project that isn't open, changing the title saved in the song too. */
export async function renameProject(user: AccountUser, project: ProjectInfo, title: string): Promise<void> {
	const song: Song = new Song(await loadProjectSong(user, project.place, project.id));
	song.title = title;
	await saveProjectSong(user, project.place, project.id, song.toBase64String(), song, project.thumbnailSource);
}
