// Copyright (c) 2012-2022 John Nesky and contributing authors, distributed under the MIT license, see accompanying the LICENSE.md file.

// DuetBox: optional Google accounts, which give access to the song hub (see Projects and HubPrompt).
// Signing in uses Firebase Authentication. Its SDK is only downloaded once someone signs in, so
// people who never use accounts don't pay for it. The database itself is used through its REST
// API, with the signed-in user's ID token.

/** The Firebase project's web app settings, from Project settings > General > Your apps in the Firebase console. */
const firebaseConfig = {
	apiKey: "AIzaSyAI9ZKRzzVWbUDZoVZptgC877qdyf5qY9A",
	authDomain: "duetbox.firebaseapp.com",
	projectId: "duetbox",
	appId: "1:676057345216:web:7b13450111d1c6afd81125",
};
export const databaseUrl: string = "https://duetbox-default-rtdb.firebaseio.com/";

const sdkUrl: string = "https://www.gstatic.com/firebasejs/11.10.0/";
/** Remembers that someone signed in on this browser, so the SDK is loaded at startup to restore the session. */
const signedInKey: string = "duetboxSignedIn";

export interface AccountUser {
	readonly uid: string;
	readonly displayName: string | null;
	readonly email: string | null;
	readonly photoURL: string | null;
	getIdToken(): Promise<string>;
}

interface FirebaseAuth {
	onAuthStateChanged(observer: (user: AccountUser | null) => void): () => void;
	signInWithPopup(provider: object): Promise<{ user: AccountUser | null }>;
	signOut(): Promise<void>;
}

interface FirebaseNamespace {
	initializeApp(options: object): object;
	auth: {
		(): FirebaseAuth;
		GoogleAuthProvider: new () => object;
	};
}

declare global {
	interface Window {
		firebase?: FirebaseNamespace;
	}
}

let authReady: Promise<FirebaseAuth> | null = null;

function loadScript(src: string): Promise<void> {
	const { promise, resolve, reject } = Promise.withResolvers<void>();
	const script: HTMLScriptElement = document.createElement("script");
	script.src = src;
	script.addEventListener("load", () => resolve());
	script.addEventListener("error", () => reject(new Error("Couldn't load the sign-in service.")));
	document.head.appendChild(script);
	return promise;
}

function getAuth(): Promise<FirebaseAuth> {
	if (authReady == null) {
		authReady = (async (): Promise<FirebaseAuth> => {
			// The auth script extends the global the app script creates, so they load in order.
			await loadScript(sdkUrl + "firebase-app-compat.js");
			await loadScript(sdkUrl + "firebase-auth-compat.js");
			const firebase: FirebaseNamespace | undefined = window.firebase;
			if (firebase == undefined) throw new Error("The sign-in service didn't start.");
			firebase.initializeApp(firebaseConfig);
			return firebase.auth();
		})();
		// Let a later attempt download the scripts again, e.g. after going back online.
		authReady.catch(() => { authReady = null; });
	}
	return authReady;
}

/** Whether someone signed in on this browser and hasn't signed out, without downloading anything. */
export function wasSignedIn(): boolean {
	return window.localStorage.getItem(signedInKey) == "true";
}

/** The signed-in user, once the SDK has restored the saved session. */
export async function getSignedInUser(): Promise<AccountUser | null> {
	const auth: FirebaseAuth = await getAuth();
	const { promise, resolve } = Promise.withResolvers<AccountUser | null>();
	const stop: () => void = auth.onAuthStateChanged(resolve);
	const user: AccountUser | null = await promise;
	stop();
	if (user == null) window.localStorage.removeItem(signedInKey);
	return user;
}

/**
 * Starts downloading the sign-in service ahead of time. Browsers only allow opening Google's
 * sign-in window right after a click, so signIn shouldn't have to wait for a download first.
 */
export function prepareSignIn(): void {
	getAuth().catch((error: unknown) => console.error(error));
}

export async function signIn(): Promise<AccountUser> {
	const auth: FirebaseAuth = await getAuth();
	const firebase: FirebaseNamespace = window.firebase!;
	const { user } = await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
	if (user == null) throw new Error("Google didn't return an account.");
	window.localStorage.setItem(signedInKey, "true");
	return user;
}

export async function signOut(): Promise<void> {
	window.localStorage.removeItem(signedInKey);
	const auth: FirebaseAuth = await getAuth();
	await auth.signOut();
}
