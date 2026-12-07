import React, { useEffect, useState, useRef } from "react";
import Image from "next/image";
import { useRouter } from "next/router";
import { Button } from "@/components/ui/button";
import {
  IconCircleFilled,
  IconPlayerPlay,
  IconArrowsShuffle2,
  IconClock,
  IconPhoto,
} from "@tabler/icons-react";
import { toast } from "sonner";
import { CoverPicker, type PickedCover } from "@/components/main/cover-picker";
import { usePlayer } from "@/context/playerContext";
import Songs from "@/components/ui/songs";
import Link from "next/link";
import { convertTime } from "@/lib/helpers";
import { coverUrl, formatQuality } from "@/lib/media";

type Album = {
  name: string;
  artist: string;
  year: number;
  cover: string;
  songs: any[];
  duration?: number;
};

export default function Album() {
  const router = useRouter();
  const [album, setAlbum] = useState<Album | null>(null);
  const { setQueueAndPlay } = usePlayer();
  const [pickingCover, setPickingCover] = useState(false);
  const [savingCover, setSavingCover] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Disable scroll restoration on mount and route change
  useEffect(() => {
    if (typeof window !== "undefined") {
      // Force scroll to top
      window.scrollTo(0, 0);

      // Disable scroll restoration for this page
      if (history.scrollRestoration) {
        history.scrollRestoration = "manual";
      }
    }

    // Cleanup - reset when leaving the page
    return () => {
      if (history.scrollRestoration) {
        history.scrollRestoration = "auto";
      }
    };
  }, [router.asPath]);

  const loadAlbum = React.useCallback(() => {
    if (!router.query.slug) return;
    window.ipc
      .invoke("getAlbumWithSongs", router.query.slug)
      .then((response) => {
        setAlbum(response);
      });
  }, [router.query.slug]);

  useEffect(() => loadAlbum(), [loadAlbum]);

  const changeCover = async ({ choice }: PickedCover) => {
    setSavingCover(true);
    try {
      await window.ipc.invoke("artwork:setAlbumCover", Number(router.query.slug), choice);
      loadAlbum();
      toast("Cover updated. The old cover image was moved to the Trash.");
    } catch (err: any) {
      toast(`Couldn't change the cover: ${String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, "")}`);
    } finally {
      setSavingCover(false);
    }
  };

  const playAlbum = () => {
    if (album) {
      setQueueAndPlay(album.songs, 0);
    }
  };

  const playAlbumAndShuffle = () => {
    if (album) {
      setQueueAndPlay(album.songs, 0, true);
    }
  };

  // e.g. "FLAC 24/96", or "FLAC 16/44.1 – 24/96" for mixed releases
  const albumQuality = React.useMemo(() => {
    const songs = album?.songs || [];
    if (!songs.length) return null;
    const codecs = Array.from(new Set(songs.map((s) => s.codec).filter(Boolean)));
    const qualities = Array.from(new Set(songs.map((s) => formatQuality(s)).filter(Boolean)));
    if (!qualities.length) return codecs[0] || null;
    const q = qualities.length === 1 ? qualities[0] : `${qualities[0]} – ${qualities[qualities.length - 1]}`;
    return codecs.length === 1 ? `${codecs[0]} ${q}` : q;
  }, [album]);

  // Calculate total duration from songs if not provided by the backend
  const calculateTotalDuration = () => {
    if (!album) return 0;

    if (album.duration) return album.duration;

    return (
      album.songs?.reduce((total, song) => total + (song.duration || 0), 0) || 0
    );
  };

  return (
    <>
      <div className="relative h-96 w-full overflow-hidden rounded-2xl">
        <Image
          alt={album ? album.name : "Album Cover"}
          src={album ? coverUrl(album.cover) : "/coverArt.png"}
          fill
          loading="lazy"
          className="mask-b-from-30% object-cover object-center blur-xl"
        />
        <div className="absolute bottom-6 left-6">
          <div className="flex items-end gap-4">
            <button
              type="button"
              onClick={() => album && setPickingCover(true)}
              title="Change cover"
              className="group relative h-52 w-52 overflow-hidden rounded-xl shadow-lg transition duration-300"
            >
              <Image
                alt={album ? album.name : "Album Cover"}
                src={album ? coverUrl(album.cover) : "/coverArt.png"}
                fill
                loading="lazy"
                className="scale-[1.01] object-cover"
              />
              <span className="absolute inset-0 flex items-center justify-center gap-1.5 bg-black/60 text-xs font-medium text-white opacity-0 transition-opacity group-hover:opacity-100">
                <IconPhoto size={14} /> {savingCover ? "Saving…" : "Change cover"}
              </span>
            </button>
            <div className="flex flex-col gap-4">
              <div>
                <h1 className="text-2xl font-medium">{album && album.name}</h1>
                <p className="flex items-center gap-2 text-sm">
                  <Link
                    href={
                      album
                        ? `/artists/${encodeURIComponent(album.artist)}`
                        : "#"
                    }
                  >
                    <span className="text-primary cursor-pointer underline-offset-2 hover:underline hover:opacity-80">
                      {album && album.artist}
                    </span>
                  </Link>
                  <IconCircleFilled stroke={2} size={5} />{" "}
                  {album && album.year ? album.year : "Unknown"}
                  <IconCircleFilled stroke={2} size={5} />{" "}
                  <span className="flex items-center gap-1">
                    <IconClock size={14} stroke={2} />
                    {album ? convertTime(calculateTotalDuration()) : "--:--"}
                  </span>
                  {albumQuality && (
                    <>
                      <IconCircleFilled stroke={2} size={5} />
                      <span>{albumQuality}</span>
                    </>
                  )}
                </p>
              </div>
              <div className="flex gap-2">
                <Button onClick={playAlbum} className="w-fit">
                  <IconPlayerPlay
                    className="fill-black dark:fill-white"
                    stroke={2}
                    size={16}
                  />{" "}
                  Play
                </Button>
                <Button className="w-fit" onClick={playAlbumAndShuffle}>
                  <IconArrowsShuffle2 stroke={2} size={16} /> Shuffle
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div className="pt-2">
        <Songs library={album?.songs} disableScroll={true} showTrackNumbers />
        <CoverPicker
          open={pickingCover}
          onOpenChange={setPickingCover}
          artist={album?.artist || ""}
          album={album?.name || ""}
          onPick={changeCover}
        />
      </div>
    </>
  );
}
