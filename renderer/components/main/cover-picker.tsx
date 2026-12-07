import React, { useCallback, useEffect, useRef, useState } from "react";
import { IconBan, IconPhoto, IconSearch } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import Spinner from "@/components/ui/spinner";

export type CoverChoice =
  | { kind: "auto" }
  | { kind: "none" }
  | { kind: "file"; token: string }
  | { kind: "musicbrainz"; releaseGroup: string };

type Candidate = {
  releaseGroup: string;
  title: string;
  artist: string;
  year: string | null;
  type: string | null;
  thumbnail: string;
};

export type PickedCover = { choice: CoverChoice; preview: string | null; label: string };

/**
 * Choose an album cover: a Cover Art Archive image (MusicBrainz's open cover
 * database) or an image file of your own.
 */
export const CoverPicker = ({
  open,
  onOpenChange,
  artist,
  album,
  allowNone,
  allowAuto,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  artist: string;
  album: string;
  /** Offer "No cover" (when importing). */
  allowNone?: boolean;
  /** Offer going back to the downloaded / embedded art (when importing). */
  allowAuto?: boolean;
  onPick: (picked: PickedCover) => void;
}) => {
  const [qArtist, setQArtist] = useState(artist);
  const [qAlbum, setQAlbum] = useState(album);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<Candidate[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Only the latest search may update the results.
  const latest = useRef(0);
  const search = useCallback(async (a: string, b: string) => {
    if (!b.trim()) return;
    const id = ++latest.current;
    setSearching(true);
    setError(null);
    try {
      const res = await window.ipc.invoke("artwork:search", a.trim(), b.trim());
      if (id !== latest.current) return;
      setResults(res?.candidates || []);
      if (res?.error) setError(`Cover Art Archive search failed: ${res.error}`);
    } catch (err: any) {
      if (id !== latest.current) return;
      setError(err?.message || "Search failed");
      setResults([]);
    } finally {
      if (id === latest.current) setSearching(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setQArtist(artist);
    setQAlbum(album);
    setResults(null);
    search(artist, album);
  }, [open, artist, album, search]);

  const pick = (picked: PickedCover) => {
    onPick(picked);
    onOpenChange(false);
  };

  const chooseFile = async () => {
    const res = await window.ipc.invoke("artwork:chooseFile");
    if (!res) return;
    if (res.error) {
      setError(res.error);
      return;
    }
    pick({
      choice: { kind: "file", token: res.token },
      preview: res.preview,
      label: `${res.name} (${res.width}×${res.height})`,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Album cover</DialogTitle>
          <DialogDescription>
            Pick a cover from Cover Art Archive, the open cover database run by MusicBrainz and the Internet Archive, or
            use an image of your own. It&apos;s saved as cover.jpg in the album folder.
          </DialogDescription>
        </DialogHeader>

        <form
          className="flex items-center gap-2 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            search(qArtist, qAlbum);
          }}
        >
          <Input value={qArtist} onChange={(e) => setQArtist(e.target.value)} placeholder="Artist" />
          <Input value={qAlbum} onChange={(e) => setQAlbum(e.target.value)} placeholder="Album" />
          <Button type="submit" className="w-fit text-xs" disabled={searching}>
            {searching ? <Spinner className="h-3.5 w-3.5" /> : <IconSearch size={14} />} Search
          </Button>
        </form>

        <div className="max-h-[50vh] min-h-40 overflow-y-auto">
          {searching && !results?.length ? (
            <div className="flex h-40 items-center justify-center gap-2 text-xs opacity-50">
              <Spinner className="h-4 w-4" /> Searching Cover Art Archive…
            </div>
          ) : results && results.length === 0 ? (
            <div className="flex h-40 flex-col items-center justify-center gap-1 text-center text-xs opacity-60">
              <p>No covers found for this album on Cover Art Archive.</p>
              <p>Try a different spelling, or use an image of your own.</p>
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-3">
              {(results || []).map((c) => (
                <button
                  key={c.releaseGroup}
                  type="button"
                  className="group flex flex-col gap-1 text-left text-xs"
                  onClick={() =>
                    pick({
                      choice: { kind: "musicbrainz", releaseGroup: c.releaseGroup },
                      preview: c.thumbnail,
                      label: `Cover Art Archive: ${c.title}${c.year ? ` (${c.year})` : ""}`,
                    })
                  }
                  title={`${c.artist} – ${c.title}`}
                >
                  <div className="aspect-square w-full overflow-hidden rounded-lg bg-black/5 ring-black/70 group-hover:ring-2 dark:bg-white/10 dark:ring-white/70">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={c.thumbnail} alt="" loading="lazy" className="h-full w-full object-cover" />
                  </div>
                  <span className="truncate font-medium">{c.title}</span>
                  <span className="truncate opacity-50">
                    {c.artist}
                    {c.year ? ` · ${c.year}` : ""}
                    {c.type ? ` · ${c.type}` : ""}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        {error && <p className="text-xs text-amber-600 dark:text-amber-400">{error}</p>}

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button variant="outline" className="w-fit text-xs" onClick={chooseFile}>
            <IconPhoto size={14} /> Choose image file…
          </Button>
          {allowNone && (
            <Button
              variant="outline"
              className="w-fit text-xs"
              onClick={() => pick({ choice: { kind: "none" }, preview: null, label: "No cover" })}
            >
              <IconBan size={14} /> No cover
            </Button>
          )}
          {allowAuto && (
            <Button
              variant="ghost"
              className="w-fit px-2 text-xs"
              onClick={() => pick({ choice: { kind: "auto" }, preview: null, label: "" })}
            >
              Use the downloaded cover
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
