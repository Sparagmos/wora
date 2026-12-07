/*
 * Album art from the Cover Art Archive (via MusicBrainz), for albums whose
 * files carry no embedded art and whose folder has no cover image.
 *
 * Found art is saved as cover.jpg (or .png) in the album folder, the same
 * place a downloaded cover would live, so it travels with the music.
 */

import { app } from "electron";
import fs from "fs";
import path from "path";
import { parseFile } from "music-metadata";
import crypto from "crypto";

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"]);
const AUDIO_EXTS = new Set([".flac", ".mp3", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".aiff", ".aif", ".alac", ".wv", ".ape"]);
const SETTINGS_FILE = () => path.join(app.getPath("userData"), "artwork-settings.json");

export type ArtworkSettings = { onlineLookup: boolean };

export const readArtworkSettings = (): ArtworkSettings => {
  try {
    const s = JSON.parse(fs.readFileSync(SETTINGS_FILE(), "utf8"));
    return { onlineLookup: s?.onlineLookup !== false };
  } catch {
    return { onlineLookup: true };
  }
};

export const writeArtworkSettings = (s: ArtworkSettings) => {
  fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(s, null, 2));
};

/* ------------------------------------------------------------------------ */
/* MusicBrainz (shared rate limit: about one request per second)             */
/* ------------------------------------------------------------------------ */

export const musicBrainzUserAgent = () => `Wora/${app.getVersion()} ( https://github.com/Sparagmos/wora )`;

let lastMbRequest = 0;
let mbQueue: Promise<unknown> = Promise.resolve();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * fetch() a musicbrainz.org URL, queued to respect the API's rate limit.
 * MusicBrainz answers 503 when it's throttling; those are retried.
 */
export const musicBrainzFetch = (url: string): Promise<Response> => {
  const run = mbQueue.then(async () => {
    let res: Response | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = lastMbRequest + 1100 - Date.now();
      if (wait > 0) await sleep(wait);
      lastMbRequest = Date.now();
      res = await fetch(url, {
        headers: { "User-Agent": musicBrainzUserAgent(), Accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status !== 503 && res.status !== 429) return res;
      const retryAfter = parseFloat(res.headers.get("retry-after") || "");
      await sleep(Number.isFinite(retryAfter) ? retryAfter * 1000 : 2000 * (attempt + 1));
    }
    return res!;
  });
  mbQueue = run.catch(() => undefined);
  return run;
};

const normalize = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s*[-–(\[]\s*(ep|single|lp)\s*[)\]]?\s*$/i, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/\((deluxe|remaster(ed)?|expanded|anniversary)[^)]*\)|\[[^\]]*\]/g, "")
    .replace(/\b(the|a|an)\b/g, "")
    .replace(/[^a-z0-9]+/g, "");

const quote = (s: string) => `"${s.replace(/(["\\])/g, "\\$1")}"`;

/** "Feather Bed - EP" / "Kezia (Remastered)" / "X [Deluxe]" -> the bare title MusicBrainz uses. */
const bareTitle = (album: string) =>
  album
    .replace(/\s*[-–(\[]\s*(ep|single|lp)\s*[)\]]?\s*$/i, "")
    .replace(/\s*[([][^)\]]*(deluxe|remaster|expanded|anniversary|edition|bonus)[^)\]]*[)\]]/gi, "")
    .trim();

type ReleaseGroup = { id: string; artists: { id: string; name: string }[] };

/** Release groups that plausibly are this album, best match first. */
export const findReleaseGroups = async (artist: string, album: string): Promise<ReleaseGroup[]> => {
  const wantAlbum = normalize(album);
  const wantArtist = normalize(artist);
  const titles = [...new Set([album, bareTitle(album)].filter(Boolean))];
  for (const title of titles) {
    const query = `releasegroup:${quote(title)} AND artist:${quote(artist)}`;
    const res = await musicBrainzFetch(
      `https://musicbrainz.org/ws/2/release-group?fmt=json&limit=10&query=${encodeURIComponent(query)}`,
    );
    if (!res.ok) throw new Error(`MusicBrainz returned ${res.status}`);
    const data: any = await res.json();
    const ids = (data["release-groups"] || [])
      .filter((rg: any) => {
        const credits = rg["artist-credit"] || [];
        const credit = credits.map((c: any) => `${c.name ?? c.artist?.name ?? ""}${c.joinphrase ?? ""}`).join("");
        const names = [credit, ...credits.map((c: any) => c.artist?.name || "")].map(normalize);
        const albumOk = normalize(rg.title || "") === wantAlbum;
        const artistOk =
          wantArtist === "variousartists" ||
          names.some((n: string) => n && (n === wantArtist || n.includes(wantArtist) || wantArtist.includes(n)));
        return albumOk && artistOk && (rg.score ?? 0) >= 80;
      })
      .map((rg: any) => ({
        id: rg.id as string,
        artists: (rg["artist-credit"] || [])
          .filter((c: any) => c.artist?.id)
          .map((c: any) => ({ id: c.artist.id as string, name: (c.artist.name || c.name) as string })),
      }));
    if (ids.length) return ids;
  }
  return [];
};

const RELEASE_GROUP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CoverImage = { data: Buffer; ext: string };

/** Front cover of a MusicBrainz release group from Cover Art Archive. */
export const downloadReleaseGroupCover = async (releaseGroup: string): Promise<CoverImage | null> => {
  if (!RELEASE_GROUP_ID.test(releaseGroup)) throw new Error("Invalid release group id");
  for (const size of ["1200", ""]) {
    const url = `https://coverartarchive.org/release-group/${releaseGroup}/front${size ? `-${size}` : ""}`;
    try {
      const res = await fetch(url, {
        redirect: "follow",
        headers: { "User-Agent": musicBrainzUserAgent() },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) continue;
      const type = res.headers.get("content-type") || "";
      if (!type.startsWith("image/")) continue;
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length < 1024) continue;
      return { data, ext: type.includes("png") ? "png" : "jpg" };
    } catch {
      // try the next size
    }
  }
  return null;
};

/** Download the front cover image for an album. */
export const fetchAlbumCover = async (
  artist: string,
  album: string,
): Promise<(CoverImage & { releaseGroup: string }) | null> => {
  if (!artist || !album || /^unknown (artist|album)$/i.test(artist) || /^unknown album$/i.test(album)) return null;
  for (const { id } of await findReleaseGroups(artist, album)) {
    const cover = await downloadReleaseGroupCover(id);
    if (cover) return { ...cover, releaseGroup: id };
  }
  return null;
};

export type CoverCandidate = {
  releaseGroup: string;
  title: string;
  artist: string;
  year: string | null;
  type: string | null;
  thumbnail: string;
};

/**
 * Release groups on MusicBrainz that might be this album and have a front
 * cover on Cover Art Archive, for the user to choose from. Looser than
 * findReleaseGroups: the user decides which one is right.
 */
export const searchCoverCandidates = async (artist: string, album: string): Promise<CoverCandidate[]> => {
  const titles = [...new Set([album, bareTitle(album)].filter(Boolean))];
  const seen = new Map<string, any>();
  for (const title of titles) {
    const query = artist ? `releasegroup:${quote(title)} AND artist:${quote(artist)}` : `releasegroup:${quote(title)}`;
    const res = await musicBrainzFetch(
      `https://musicbrainz.org/ws/2/release-group?fmt=json&limit=8&query=${encodeURIComponent(query)}`,
    );
    if (!res.ok) throw new Error(`MusicBrainz returned ${res.status}`);
    const data: any = await res.json();
    for (const rg of data["release-groups"] || []) if ((rg.score ?? 0) >= 60 && !seen.has(rg.id)) seen.set(rg.id, rg);
    if (seen.size >= 4) break;
  }

  const checked = await Promise.all(
    [...seen.values()].slice(0, 8).map(async (rg: any): Promise<CoverCandidate | null> => {
      try {
        const res = await fetch(`https://coverartarchive.org/release-group/${rg.id}`, {
          headers: { "User-Agent": musicBrainzUserAgent(), Accept: "application/json" },
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) return null; // no art for this release group
        const art: any = await res.json();
        const front = (art.images || []).find((i: any) => i.front) || art.images?.[0];
        const thumbnail = front?.thumbnails?.["500"] || front?.thumbnails?.large || front?.thumbnails?.["250"] || front?.image;
        if (!thumbnail || !/^https:\/\//.test(thumbnail.replace(/^http:/, "https:"))) return null;
        return {
          releaseGroup: rg.id,
          title: rg.title,
          artist: (rg["artist-credit"] || []).map((c: any) => `${c.name ?? c.artist?.name ?? ""}${c.joinphrase ?? ""}`).join(""),
          year: rg["first-release-date"]?.slice(0, 4) || null,
          type: [rg["primary-type"], ...(rg["secondary-types"] || [])].filter(Boolean).join(" + ") || null,
          thumbnail: thumbnail.replace(/^http:/, "https:"),
        };
      } catch {
        return null;
      }
    }),
  );
  return checked.filter((c): c is CoverCandidate => !!c);
};

/* ------------------------------------------------------------------------ */
/* Album folders                                                             */
/* ------------------------------------------------------------------------ */

export const folderHasCoverImage = async (folder: string) => {
  try {
    return (await fs.promises.readdir(folder)).some((n) => IMAGE_EXTS.has(path.extname(n).toLowerCase()) && !n.startsWith("."));
  } catch {
    return false;
  }
};

const folderHasEmbeddedArt = async (folder: string) => {
  let names: string[];
  try {
    names = (await fs.promises.readdir(folder)).filter((n) => AUDIO_EXTS.has(path.extname(n).toLowerCase())).sort();
  } catch {
    return false;
  }
  // Albums are tagged consistently; checking a few files is enough.
  for (const n of names.slice(0, 3)) {
    try {
      const { common } = await parseFile(path.join(folder, n), { skipCovers: false, skipPostHeaders: true });
      if (common.picture?.length) return true;
    } catch {
      // unreadable file: keep looking
    }
  }
  return false;
};

export type CoverLookupResult = {
  folder: string;
  artist: string;
  album: string;
  status: "saved" | "not-found" | "has-art" | "error";
  file?: string;
  error?: string;
};

/**
 * For each album folder with no cover image and no embedded art, look the
 * album up online and save the front cover into the folder.
 */
export const fillMissingCovers = async (
  albums: { artist: string; album: string; folder: string }[],
  onProgress?: (done: number, total: number) => void,
): Promise<CoverLookupResult[]> => {
  const results: CoverLookupResult[] = [];
  let done = 0;
  for (const a of albums) {
    const base = { folder: a.folder, artist: a.artist, album: a.album };
    try {
      if (!fs.existsSync(a.folder) || (await folderHasCoverImage(a.folder)) || (await folderHasEmbeddedArt(a.folder))) {
        results.push({ ...base, status: "has-art" });
      } else {
        const cover = await fetchAlbumCover(a.artist, a.album);
        if (cover) {
          const file = path.join(a.folder, `cover.${cover.ext}`);
          if (!fs.existsSync(file)) await fs.promises.writeFile(file, cover.data, { flag: "wx" });
          results.push({ ...base, status: "saved", file });
        } else {
          results.push({ ...base, status: "not-found" });
        }
      }
    } catch (err: any) {
      results.push({ ...base, status: "error", error: err?.message || String(err) });
    }
    onProgress?.(++done, albums.length);
  }
  return results;
};

/* ------------------------------------------------------------------------ */
/* Saving a chosen cover                                                     */
/* ------------------------------------------------------------------------ */

const COVER_FILE = /^(cover|folder|front)$/i;

/**
 * Save `image` as cover.<ext> in an album folder. Existing cover/folder/front
 * images are moved to the Trash first, so the new one is the folder's cover.
 */
export const saveAlbumCover = async (folder: string, image: CoverImage) => {
  const { shell } = await import("electron");
  for (const n of await fs.promises.readdir(folder)) {
    if (IMAGE_EXTS.has(path.extname(n).toLowerCase()) && COVER_FILE.test(path.parse(n).name)) {
      await shell.trashItem(path.join(folder, n));
    }
  }
  const file = path.join(folder, `cover.${image.ext}`);
  await fs.promises.writeFile(file, image.data);
  return file;
};

const MAX_COVER_BYTES = 30 * 1024 * 1024;

/** Read an image file the user picked. */
export const readImageFile = async (file: string): Promise<CoverImage> => {
  const ext = path.extname(file).toLowerCase().replace(".jpeg", ".jpg").slice(1);
  if (!IMAGE_EXTS.has(`.${ext}`) && ext !== "jpg") throw new Error("Not an image file");
  const stat = await fs.promises.stat(file);
  if (stat.size > MAX_COVER_BYTES) throw new Error("Image is larger than 30 MB");
  return { data: await fs.promises.readFile(file), ext };
};

export const imageDataUrl = (image: CoverImage) =>
  `data:image/${image.ext === "jpg" ? "jpeg" : image.ext};base64,${image.data.toString("base64")}`;

/** A cover choice made in the UI. Files must have come through the file picker. */
export type CoverChoice =
  | { kind: "auto" }
  | { kind: "none" }
  | { kind: "file"; token: string }
  | { kind: "musicbrainz"; releaseGroup: string };

const pickedFiles = new Map<string, string>(); // token -> path

/** Remember a file the user picked in the native dialog; returns a token for it. */
export const rememberPickedFile = (file: string) => {
  const token = crypto.randomUUID();
  pickedFiles.set(token, file);
  return token;
};

/** The image a choice refers to, or null for auto/none. */
export const resolveCoverChoice = async (choice: CoverChoice | undefined): Promise<CoverImage | null> => {
  if (!choice) return null;
  if (choice.kind === "file") {
    const file = pickedFiles.get(choice.token);
    if (!file) throw new Error("Pick the image again");
    return readImageFile(file);
  }
  if (choice.kind === "musicbrainz") {
    const cover = await downloadReleaseGroupCover(choice.releaseGroup);
    if (!cover) throw new Error("Cover Art Archive has no front cover for that release");
    return cover;
  }
  return null;
};
