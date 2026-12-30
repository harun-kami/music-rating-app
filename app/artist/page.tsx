"use client";

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';

interface RelatedArtist {
  id: string;
  name: string;
  reason: string;
  isFeat: boolean;
}

function ArtistContent() {
  const searchParams = useSearchParams();
  const id = searchParams.get('id');
  const router = useRouter();
  const [artist, setArtist] = useState<any>(null);
  const [albums, setAlbums] = useState<any[]>([]);
  const [myRankings, setMyRankings] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  
  const [showAllRankings, setShowAllRankings] = useState(false);
  const [artistEditorial, setArtistEditorial] = useState<any>(null);
  const [relatedArtists, setRelatedArtists] = useState<RelatedArtist[]>([]);

  const calculateScore = (ratings: any, tracks: any[]) => {
    if (!ratings || !tracks || tracks.length === 0) return "0.0";
    const rankMap: { [key: string]: number } = { "S": 5, "A": 4, "B": 3, "C": 2, "D": 1 };
    let totalPoints = 0, validTrackCount = 0;
    Object.values(ratings).forEach((rank: any) => {
      if (rank !== "-" && rankMap[rank]) {
        totalPoints += rankMap[rank];
        validTrackCount++;
      }
    });
    if (validTrackCount === 0) return "0.0";
    return ((totalPoints / (validTrackCount * 5)) * 10).toFixed(1);
  };

  useEffect(() => {
    const fetchArtistData = async () => {
      if (!id || id === "undefined" || id === "null") {
        setErrorMsg("Artist ID not found.");
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      setErrorMsg("");
      setShowAllRankings(false);
      setArtistEditorial(null);
      setRelatedArtists([]);

      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) {
          router.push('/login');
          return;
        }

        // ★修正：&country=JP を追加
        const res = await fetch(`https://itunes.apple.com/lookup?id=${id}&entity=album&limit=200&country=JP&lang=en_us`);
        
        if (!res.ok) throw new Error('iTunes Network Error');
        const data = await res.json();

        let mainArtistName = "Unknown Artist";
        let mainGenre = "Hip-Hop/Rap";

        if (!data.results || data.results.length === 0) {
          setArtist({ name: mainArtistName, images: [] });
          setAlbums([]);
        } else {
          const artistInfo = data.results[0];
          mainArtistName = artistInfo.artistName || "Unknown Artist";
          mainGenre = artistInfo.primaryGenreName || "Hip-Hop/Rap";
          const seenCollectionIds = new Set();
          
          const albumList = data.results.slice(1)
            .filter((item: any) => {
              const lowerName = item.collectionName?.toLowerCase() || "";
              
              const isExplicitlyClean = item.collectionExplicitness === 'cleaned';
              const isCleanTitle = lowerName.includes('clean');
              const isDuplicate = seenCollectionIds.has(item.collectionId);
              const isSingle = lowerName.endsWith('- single') || lowerName.endsWith(' - single');

              if (!isExplicitlyClean && !isCleanTitle && !isDuplicate && !isSingle) {
                seenCollectionIds.add(item.collectionId);
                return true;
              }
              return false;
            })
            .map((item: any) => ({
              id: String(item.collectionId),
              name: item.collectionName,
              images: [{ url: item.artworkUrl100?.replace('100x100bb', '600x600bb') || "" }],
              release_date: item.releaseDate,
            }))
            .sort((a: any, b: any) => 
              new Date(b.release_date).getTime() - new Date(a.release_date).getTime()
            );

          setArtist({
            name: mainArtistName,
            images: [{ url: albumList[0]?.images[0]?.url || "" }] 
          });
          setAlbums(albumList);
        }

        const { data: revData } = await supabase
          .from('reviews')
          .select('*')
          .eq('artist_id', id)
          .eq('user_id', user.id);

        const sorted = (revData || []).sort((a: any, b: any) => b.score - a.score);
        setMyRankings(sorted);

        const { data: edData } = await supabase
          .from('artist_editorials')
          .select('*')
          .eq('artist_id', id)
          .maybeSingle();

        if (edData) {
          setArtistEditorial(edData);
        }

        const fetchRelated = async () => {
          try {
            const relatedList: RelatedArtist[] = [];
            const addedIds = new Set<string>([String(id)]);
            const addedNames = new Set<string>([mainArtistName.toLowerCase()]);

            // ★修正：&country=JP を追加
            const songsRes = await fetch(`https://itunes.apple.com/lookup?id=${id}&entity=song&limit=150&country=JP&lang=en_us`);
            if (songsRes.ok) {
              const songsData = await songsRes.json();
              const tracks = (songsData.results || []).slice(1);
              const featCounts: { [name: string]: number } = {};

              tracks.forEach((t: any) => {
                const trackName = t.trackName || "";
                const featMatch = trackName.match(/[\(\[](?:feat\.?|ft\.?)\s+([^\)\]]+)[\)\]]/i);
                if (featMatch && featMatch[1]) {
                  const names = featMatch[1].split(/\s*(?:,|&|\band\b)\s*/i);
                  names.forEach((rawName: string) => {
                    const clean = rawName.trim();
                    if (clean && clean.toLowerCase() !== mainArtistName.toLowerCase()) {
                      featCounts[clean] = (featCounts[clean] || 0) + 1;
                    }
                  });
                }
              });

              const topFeats = Object.entries(featCounts)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 6);

              const mainGenreLower = mainGenre.toLowerCase();

              const featLookups = await Promise.all(
                topFeats.map(async ([featName, count]) => {
                  try {
                    // ★修正：&country=JP を追加し、limit=5 で複数候補を取得してジャンル照合
                    const r = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(featName)}&entity=musicArtist&limit=5&country=JP&lang=en_us`);
                    const d = await r.json();
                    const candidates = d.results || [];
                    if (candidates.length === 0) return null;

                    const targetNameLower = featName.toLowerCase();

                    const isGenreMatch = (c: any) => {
                      const g = (c.primaryGenreName || "").toLowerCase();
                      if (!g) return false;
                      return g === mainGenreLower || g.includes(mainGenreLower) || mainGenreLower.includes(g);
                    };

                    // 優先度: 1. 名前完全一致＋同ジャンル → 2. 同ジャンル → 3. 名前完全一致 → 4. 先頭
                    const bestMatch =
                      candidates.find((c: any) => (c.artistName || "").toLowerCase() === targetNameLower && isGenreMatch(c)) ||
                      candidates.find((c: any) => isGenreMatch(c)) ||
                      candidates.find((c: any) => (c.artistName || "").toLowerCase() === targetNameLower) ||
                      candidates[0];

                    if (bestMatch && bestMatch.artistId) {
                      return {
                        id: String(bestMatch.artistId),
                        name: bestMatch.artistName,
                        reason: `FEAT. ×${count}`,
                        isFeat: true,
                      };
                    }
                  } catch {
                    return null;
                  }
                  return null;
                })
              );

              featLookups.forEach((item) => {
                if (item && !addedIds.has(item.id) && !addedNames.has(item.name.toLowerCase())) {
                  addedIds.add(item.id);
                  addedNames.add(item.name.toLowerCase());
                  relatedList.push(item);
                }
              });
            }

            if (relatedList.length < 10) {
              // ★修正：&country=JP を追加
              const genreRes = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(mainGenre)}&entity=album&limit=40&country=JP&lang=en_us`);
              if (genreRes.ok) {
                const genreData = await genreRes.json();
                const items = genreData.results || [];
                for (const item of items) {
                  if (relatedList.length >= 10) break;
                  const aId = String(item.artistId || "");
                  const aName = item.artistName || "";
                  if (aId && aName && !addedIds.has(aId) && !addedNames.has(aName.toLowerCase()) && aName !== "Various Artists") {
                    addedIds.add(aId);
                    addedNames.add(aName.toLowerCase());
                    relatedList.push({
                      id: aId,
                      name: aName,
                      reason: mainGenre.toUpperCase(),
                      isFeat: false,
                    });
                  }
                }
              }
            }

            setRelatedArtists(relatedList.slice(0, 10));
          } catch (err) {
            console.error("Related artists fetch failed:", err);
          }
        };

        fetchRelated();
        
      } catch (e) {
        setErrorMsg("Network Error. Please try again.");
      } finally {
        setIsLoading(false);
      }
    };
    fetchArtistData();
  }, [id, router]);

  if (isLoading) return <div className="min-h-screen bg-[#121212] flex items-center justify-center text-orange-500 font-black tracking-widest animate-pulse">DIGGING...</div>;

  if (errorMsg) return (
    <div className="min-h-screen bg-[#121212] flex flex-col items-center justify-center p-6 text-center">
      <h2 className="text-orange-500 font-black text-2xl mb-4 uppercase tracking-tighter italic">ERROR: {errorMsg}</h2>
      <Link href="/" className="text-gray-500 underline uppercase text-[10px] font-black italic tracking-widest transition-colors hover:text-orange-500">Back to Library</Link>
    </div>
  );

  const topThreeRankings = myRankings.slice(0, 3);
  const remainingRankings = myRankings.slice(3);

  return (
    <main className="min-h-screen bg-[#121212] text-white p-4 md:p-12 pt-12 md:pt-8 font-sans overflow-x-hidden text-left">
      <div className="max-w-4xl mx-auto">
        <header className="flex justify-between items-center mb-10">
          <Link href="/" className="text-gray-500 hover:text-orange-500 text-[10px] font-black uppercase italic tracking-widest transition-colors">← Library</Link>
          <h1 className="text-xl font-black italic text-orange-500 uppercase leading-none select-none">MY DIGS.</h1>
        </header>

        <div className="relative h-56 md:h-80 w-full mb-12 md:mb-16 overflow-hidden rounded-[1.5rem] md:rounded-[2rem] border border-gray-800 shadow-2xl bg-gray-900">
          {artist?.images?.[0]?.url && (
            <img src={artist.images[0].url} className="w-full h-full object-cover opacity-20 blur-xl scale-110" alt="" />
          )}
          <div className="absolute inset-0 flex items-center justify-center px-4">
            <h1 className="text-3xl sm:text-4xl md:text-7xl font-black italic tracking-tighter text-white uppercase text-center leading-none break-words max-w-full">
              {artist?.name || "Unknown Artist"}
            </h1>
          </div>
        </div>

        {myRankings.length > 0 && (
          <section className="mb-16 md:mb-20 px-1 md:px-0">
            <h2 className="text-xl md:text-2xl font-black italic text-white uppercase tracking-tighter mb-8 flex items-center gap-4">
              My Rankings <div className="flex-1 h-px bg-orange-500/20"></div>
            </h2>
            
            <div className="grid gap-4">
              {topThreeRankings.map((rev) => {
                const displayRank = myRankings.findIndex(r => r.score === rev.score) + 1;
                return (
                  <Link key={rev.id} href={`/review/detail?id=${rev.id}`} className="group flex items-center bg-[#1a1a1a] p-3 md:p-4 rounded-[1.5rem] md:rounded-3xl border border-gray-800 hover:border-orange-500/50 transition-all">
                    <div className="flex-none w-10 md:w-14 text-2xl md:text-4xl font-black italic text-orange-500/20 group-hover:text-orange-500 transition-colors -ml-1 md:-ml-4 mr-2 flex items-center justify-center">
                      #{displayRank}
                    </div>
                    <img src={rev.image} className="w-12 h-12 md:w-16 md:h-16 rounded-lg md:rounded-xl object-cover mr-4 md:mr-6 shadow-xl flex-none" alt="" />
                    <div className="flex-1 min-w-0">
                      <h3 className="font-black text-[11px] md:text-lg uppercase italic truncate group-hover:text-orange-500 transition-colors">{rev.title}</h3>
                    </div>
                    <div className="text-right ml-2 md:ml-4 flex-none">
                      <div className="text-xl md:text-3xl font-black text-orange-500 italic">
                        {calculateScore(rev.ratings, rev.tracks)}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>

            {remainingRankings.length > 0 && (
              <div>
                <div 
                  className={`grid gap-4 transition-all duration-500 ease-in-out overflow-hidden ${
                    showAllRankings ? 'max-h-[3000px] opacity-100 mt-4' : 'max-h-0 opacity-0 mt-0'
                  }`}
                >
                  {remainingRankings.map((rev) => {
                    const displayRank = myRankings.findIndex(r => r.score === rev.score) + 1;
                    return (
                      <Link key={rev.id} href={`/review/detail?id=${rev.id}`} className="group flex items-center bg-[#1a1a1a] p-3 md:p-4 rounded-[1.5rem] md:rounded-3xl border border-gray-800 hover:border-orange-500/50 transition-all">
                        <div className="flex-none w-10 md:w-14 text-2xl md:text-4xl font-black italic text-orange-500/20 group-hover:text-orange-500 transition-colors -ml-1 md:-ml-4 mr-2 flex items-center justify-center">
                          #{displayRank}
                        </div>
                        <img src={rev.image} className="w-12 h-12 md:w-16 md:h-16 rounded-lg md:rounded-xl object-cover mr-4 md:mr-6 shadow-xl flex-none" alt="" />
                        <div className="flex-1 min-w-0">
                          <h3 className="font-black text-[11px] md:text-lg uppercase italic truncate group-hover:text-orange-500 transition-colors">{rev.title}</h3>
                        </div>
                        <div className="text-right ml-2 md:ml-4 flex-none">
                          <div className="text-xl md:text-3xl font-black text-orange-500 italic">
                            {calculateScore(rev.ratings, rev.tracks)}
                          </div>
                        </div>
                      </Link>
                    );
                  })}
                </div>

                <button
                  onClick={() => setShowAllRankings(!showAllRankings)}
                  className="w-full mt-4 py-3 md:py-4 bg-[#1a1a1a]/60 hover:bg-[#1a1a1a] border border-gray-800/80 hover:border-orange-500/40 rounded-2xl text-[9px] md:text-[10px] font-black text-gray-500 hover:text-orange-500 uppercase italic tracking-[0.3em] transition-all flex items-center justify-center gap-2 active:scale-[0.99]"
                >
                  <span>
                    {showAllRankings ? 'CLOSE ARCHIVE' : `VIEW ALL (${myRankings.length})`}
                  </span>
                  <span className={`text-[8px] transition-transform duration-300 ${showAllRankings ? 'rotate-180 text-orange-500' : ''}`}>
                    ▼
                  </span>
                </button>
              </div>
            )}
          </section>
        )}

        {(artistEditorial?.brands?.length > 0 || artistEditorial?.style_note) && (
          <section className="px-1 md:px-0 mb-16 md:mb-20">
            <div className="flex justify-between items-end mb-6 pb-4 border-b border-gray-900">
              <div className="flex items-center gap-3">
                <h2 className="text-[10px] font-black text-orange-500 uppercase tracking-[0.3em] italic">
                  Style & Culture // Worn Brands
                </h2>
              </div>
              {artistEditorial?.brands?.length > 2 && (
                <span className="text-[8px] font-bold text-gray-700 uppercase italic tracking-widest">Swipe →</span>
              )}
            </div>

            {artistEditorial?.style_note && (
              <p className="text-[10px] md:text-xs text-gray-400 font-bold leading-relaxed mb-6 border-l-2 border-orange-500/50 pl-3 whitespace-pre-wrap italic">
                {artistEditorial.style_note}
              </p>
            )}

            {artistEditorial?.brands?.length > 0 && (
              <div className="flex overflow-x-auto gap-4 md:gap-5 pb-4 pt-1 scrollbar-hide snap-x">
                {artistEditorial.brands.map((brand: any, idx: number) => (
                  <div 
                    key={idx} 
                    className="flex-none w-36 sm:w-44 bg-[#1a1a1a] border border-gray-800 hover:border-orange-500/60 rounded-2xl p-4 flex flex-col justify-between aspect-[4/3] group transition-all duration-300 snap-start shadow-xl relative overflow-hidden"
                  >
                    <div className="flex justify-between items-center z-10">
                      <span className="text-[7px] font-black text-gray-600 group-hover:text-orange-500/80 uppercase tracking-[0.2em] transition-colors">
                        {brand.tag || "ARCHIVE"}
                      </span>
                      <span className="text-[8px] text-gray-800 group-hover:text-orange-500 font-black italic transition-colors">
                        0{idx + 1}
                      </span>
                    </div>

                    <div className="my-auto flex items-center justify-center h-14 px-2 z-10">
                      {brand.logo ? (
                        <img 
                          src={brand.logo} 
                          alt={brand.name} 
                          className="max-h-full max-w-full object-contain filter grayscale contrast-125 group-hover:grayscale-0 transition-all duration-500"
                        />
                      ) : (
                        <span className="text-sm md:text-base font-black italic text-white group-hover:text-orange-500 uppercase tracking-tighter text-center leading-none transition-colors break-words">
                          {brand.name}
                        </span>
                      )}
                    </div>

                    <div className="border-t border-gray-800/60 pt-2 flex justify-between items-center z-10">
                      <span className="text-[9px] font-black text-gray-400 group-hover:text-white uppercase tracking-widest truncate">
                        {brand.name}
                      </span>
                    </div>

                    <div className="absolute -bottom-3 -right-2 text-4xl font-black italic text-white/[0.02] group-hover:text-orange-500/[0.05] pointer-events-none select-none uppercase tracking-tighter transition-colors">
                      {brand.name}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        <section className="px-1 md:px-0 pb-12">
          <div className="flex justify-between items-end mb-6 pb-4 border-b border-gray-900">
            <h2 className="text-[10px] font-black text-gray-500 uppercase tracking-[0.3em]">Discography</h2>
            <span className="text-[8px] font-bold text-gray-700 uppercase italic tracking-widest">Swipe →</span>
          </div>
          
          <div className="flex overflow-x-auto gap-4 md:gap-6 pb-6 pt-1 scrollbar-hide snap-x">
            {albums.map((album) => {
              const isRated = myRankings.some(r => String(r.id) === String(album.id));
              return (
                <div key={album.id} className="flex-none w-36 sm:w-44 md:w-48 group relative snap-start">
                  <Link href={`/review?id=${album.id}`}>
                    <div className={`relative aspect-square mb-3 overflow-hidden rounded-xl md:rounded-2xl border transition-all duration-500 shadow-xl 
                      ${isRated ? 'border-orange-500 shadow-orange-500/20' : 'border-gray-800 group-hover:border-gray-500'}`}>
                      <img 
                        src={album.images?.[0]?.url} 
                        className={`w-full h-full object-cover transition-all duration-700 group-hover:scale-110 
                          ${isRated ? '' : 'grayscale hover:grayscale-0'}`} 
                        alt="" 
                      />
                      {isRated && (
                        <div className="absolute top-2 right-2 md:top-3 md:right-3 bg-orange-500 text-black text-[7px] md:text-[8px] font-black px-1.5 md:px-2 py-0.5 rounded-full shadow-lg">
                          DIGGED
                        </div>
                      )}
                    </div>
                    <h3 className="font-bold text-[10px] md:text-xs line-clamp-2 leading-tight group-hover:text-orange-500 transition-colors px-1">
                      {album.name}
                    </h3>
                    <p className="text-[8px] md:text-[10px] text-gray-700 font-bold mt-1.5 px-1 italic">
                      {album.release_date ? new Date(album.release_date).getFullYear() : "----"}
                    </p>
                  </Link>
                </div>
              );
            })}
          </div>
        </section>

        {relatedArtists.length > 0 && (
          <section className="px-1 md:px-0 pb-20 pt-4">
            <div className="flex justify-between items-end mb-6 pb-4 border-b border-gray-900">
              <h2 className="text-[10px] font-black text-gray-500 uppercase tracking-[0.3em]">Related Artists</h2>
              <span className="text-[8px] font-bold text-gray-700 uppercase italic tracking-widest">Dig Next</span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
              {relatedArtists.map((rel) => (
                <Link
                  key={rel.id}
                  href={`/artist?id=${rel.id}`}
                  className="group bg-[#1a1a1a] border border-gray-800 hover:border-orange-500/60 rounded-2xl p-3.5 flex flex-col justify-between min-h-[76px] transition-all active:scale-95 shadow-lg"
                >
                  <div className="flex justify-between items-center mb-2">
                    <span className={`text-[7px] font-black uppercase tracking-[0.15em] ${rel.isFeat ? 'text-orange-500' : 'text-gray-600'}`}>
                      {rel.reason}
                    </span>
                    <span className="text-[9px] text-gray-700 group-hover:text-orange-500 transition-colors">↗</span>
                  </div>
                  <span className="font-black text-[11px] md:text-xs uppercase italic text-white group-hover:text-orange-500 truncate transition-colors">
                    {rel.name}
                  </span>
                </Link>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}

export default function ArtistPage() {
  return (
    <Suspense fallback={<div className="bg-[#121212] min-h-screen" />}>
      <ArtistContent />
    </Suspense>
  );
}