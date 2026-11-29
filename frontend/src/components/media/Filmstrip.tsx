'use client';

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CDN_CONFIGURED, thumbnailSrcSet, thumbnailUrlFromKey } from '@/lib/api/media';
import { blurhashAverageColor } from '@/lib/utils/blurhashCache';

export interface FilmstripItem {
    id: string;
    thumbnailKey?: string | null;
    blurHash?: string | null;
}

/** What a gallery hands the lightbox so it can show (and page) a filmstrip. */
export interface FilmstripSource {
    /** The loaded items, in the order the gallery shows them. */
    items: FilmstripItem[];
    /**
     * Global index of `items[0]` when the source is a sliding window (see
     * useWindowedMedia). Thumbnails sit at their global index, so evicting a page
     * at either end never moves the ones that remain.
     */
    windowStart?: number;
    onSelect: (id: string) => void;
    onLoadMore?: () => void;
    hasMore?: boolean;
    isLoadingMore?: boolean;
    onLoadPrevious?: () => void;
    hasPrevious?: boolean;
    isLoadingPrevious?: boolean;
}

interface FilmstripProps extends FilmstripSource {
    currentId: string;
    /** Custom thumbnail URL (share links). Defaults to the CDN key or API redirect. */
    thumbnailSrc?: (id: string) => string;
    /** True while the user is dragging or flinging the strip, until it settles. */
    onScrubbingChange?: (scrubbing: boolean) => void;
}

const THUMB = 48;
const GAP = 4;
/** One thumbnail plus its share of the gap; every position is a multiple of this. */
const CELL = THUMB + GAP;
/** Cells rendered beyond each edge of the viewport. */
const OVERSCAN = 12;
/** Ask for the next page while this many cells remain before the loaded edge. */
const LOAD_AHEAD = 60;
/** Quiet period after the last scroll event before the strip counts as stopped. */
const SETTLE_MS = 140;
/** Mouse travel before a press becomes a drag rather than a click. */
const DRAG_SLOP_PX = 5;
/** Wheel travel that counts as one step; a Windows mouse notch is ~100px. */
const WHEEL_STEP_PX = 40;

/** Content height, without the safe-area padding. MediaLightbox sizes the photo around it. */
export const FILMSTRIP_HEIGHT = THUMB + 16;

/**
 * A horizontal thumbnail scrubber pinned under the lightbox.
 *
 * The strip is a native horizontal scroller, so touch gets the platform's momentum
 * for free and, on coarse pointers, CSS mandatory snapping lands each fling on a
 * thumbnail. Fine pointers have no CSS snap — a mouse drag writes scrollLeft every
 * frame, which mandatory snapping would quantise into jumps — so the strip snaps
 * itself once it settles instead.
 *
 * Padding of half the viewport on both sides means `scrollLeft === index * CELL`
 * centres item `index`, which makes "which thumbnail is centred" a division.
 *
 * Virtualised: only the cells in view (plus overscan) are in the DOM, absolutely
 * positioned inside a spacer as wide as every item up to the end of the window.
 *
 * Who drives whom: any scroll the strip did not start itself — a drag, a wheel, a
 * fling coasting — reports the centred item up through `onSelect`, and `currentId`
 * coming back down is ignored until the strip settles. Otherwise `currentId` is
 * authoritative (a swipe on the photo, an arrow key, a tap) and the strip scrolls
 * itself to centre it, flagged as its own scroll so the thumbnails it passes on the
 * way do not yank the main view.
 */
export function Filmstrip({
    items,
    windowStart = 0,
    currentId,
    onSelect,
    thumbnailSrc,
    onScrubbingChange,
    onLoadMore,
    hasMore,
    isLoadingMore,
    onLoadPrevious,
    hasPrevious,
    isLoadingPrevious,
}: FilmstripProps) {
    const scrollerRef = useRef<HTMLDivElement>(null);
    const [viewportWidth, setViewportWidth] = useState(0);
    const [range, setRange] = useState({ first: 0, last: -1 });

    const total = windowStart + items.length;
    const side = Math.max(0, viewportWidth / 2 - CELL / 2);

    const indexById = useMemo(() => {
        const map = new Map<string, number>();
        items.forEach((item, i) => map.set(item.id, windowStart + i));
        return map;
    }, [items, windowStart]);
    const currentIndex = indexById.get(currentId) ?? -1;

    /** The user owns the scroll position: touching, dragging, wheeling or coasting. */
    const interactingRef = useRef(false);
    const touchingRef = useRef(false);
    const scrubbingRef = useRef(false);
    /**
     * A scroll this component started (centring on `currentId`, squaring up). Every
     * other scroll is the user's — including a fling still coasting after the settle
     * timer fired, which is why ownership is decided per scroll and not per gesture.
     */
    const programmaticRef = useRef(false);
    const programmaticTimerRef = useRef<number | undefined>(undefined);
    /** The last item (and its index) the strip itself reported up, or followed. */
    const reportedIdRef = useRef<string | null>(null);
    const reportedIndexRef = useRef(-1);
    const settleTimerRef = useRef<number | undefined>(undefined);
    const rafRef = useRef<number | undefined>(undefined);
    const dragRef = useRef<{ pointerId: number; startX: number; startScroll: number; moved: boolean } | null>(null);
    /** Set when a mouse drag ends, so the click that follows does not select. */
    const suppressClickRef = useRef(false);
    /**
     * The strip has been placed on the current item once. Until then scrollLeft is 0,
     * which is nowhere the strip is ever really shown, so nothing is rendered or paged
     * from it (see updateRange).
     */
    const hasCenteredRef = useRef(false);
    /** The cell under the centre line as of the last scroll frame, for the detent tick. */
    const tickIndexRef = useRef(-1);
    /** Wheel travel not yet worth a step, and the cell the last step was heading to. */
    const wheelRef = useRef<{ accumulated: number; target: number | null }>({ accumulated: 0, target: null });

    // Event handlers are attached once; they read the latest props from here.
    const latest = useRef({ items, windowStart, total, onSelect, onScrubbingChange });
    latest.current = { items, windowStart, total, onSelect, onScrubbingChange };

    const setScrubbing = useCallback((value: boolean) => {
        if (scrubbingRef.current === value) return;
        scrubbingRef.current = value;
        latest.current.onScrubbingChange?.(value);
    }, []);

    /** The global index under the centre line, clamped to the strip. */
    const centredIndex = useCallback(() => {
        const el = scrollerRef.current;
        if (!el) return -1;
        const { total } = latest.current;
        return Math.min(Math.max(Math.round(el.scrollLeft / CELL), 0), total - 1);
    }, []);

    const itemAt = useCallback((index: number) => {
        const { items, windowStart } = latest.current;
        return items[index - windowStart];
    }, []);

    const report = useCallback(
        (index: number) => {
            const item = itemAt(index);
            // A placeholder (a page not loaded yet) has no id to show.
            if (!item) return;
            reportedIndexRef.current = index;
            if (item.id === reportedIdRef.current) return;
            reportedIdRef.current = item.id;
            latest.current.onSelect(item.id);
        },
        [itemAt]
    );

    const updateRange = useCallback(() => {
        const el = scrollerRef.current;
        // Not before the strip is placed. A range taken at the mount-time scrollLeft of
        // 0 was committed for one render, and that was enough: its first cell sits
        // within LOAD_AHEAD of the window's start, so every lightbox opened below the
        // first window asked for the previous page. That page evicted the window's last
        // one, which is where the photo just tapped usually is; the strip, now longer
        // than its content, was clamped back to the new end, and that clamp was taken
        // for a scrub and replaced the photo with the window's last item, every time.
        if (!el || !hasCenteredRef.current) return;
        const { total } = latest.current;
        const sideNow = Math.max(0, el.clientWidth / 2 - CELL / 2);
        const first = Math.max(0, Math.floor((el.scrollLeft - sideNow) / CELL) - OVERSCAN);
        const last = Math.min(total - 1, Math.ceil((el.scrollLeft + el.clientWidth - sideNow) / CELL) + OVERSCAN);
        setRange((prev) => (prev.first === first && prev.last === last ? prev : { first, last }));
    }, []);

    const endProgrammatic = useCallback(() => {
        window.clearTimeout(programmaticTimerRef.current);
        programmaticRef.current = false;
        // Hand snapping back to CSS (see scrollToIndex). The strip is on a cell
        // boundary by now, so this does not move it.
        if (scrollerRef.current) scrollerRef.current.style.scrollSnapType = '';
    }, []);

    /** The scrolls that follow are the strip's own, until they go quiet. */
    const beginProgrammatic = useCallback(() => {
        programmaticRef.current = true;
        // Backstop in case no scroll event ever arrives; each one that does
        // pushes this out, so it clears once the scroll goes quiet.
        window.clearTimeout(programmaticTimerRef.current);
        programmaticTimerRef.current = window.setTimeout(endProgrammatic, SETTLE_MS * 2);
    }, [endProgrammatic]);

    /** Scroll that the strip's own scroll handler will not mistake for the user. */
    const scrollToIndex = useCallback(
        (index: number, behavior: ScrollBehavior) => {
            const el = scrollerRef.current;
            if (!el) return;
            const target = index * CELL;
            if (Math.abs(el.scrollLeft - target) < 0.5) return;
            beginProgrammatic();
            // Mandatory snapping applies to scrollTo as well, and only the cells
            // around the old position are in the DOM yet. A jump further than that
            // got snapped to the last rendered thumbnail, so opening a photo deep in
            // the library showed one ~17 cells in instead. Snapping is off until
            // this scroll ends.
            el.style.scrollSnapType = 'none';
            el.scrollTo({ left: target, behavior });
        },
        [beginProgrammatic]
    );

    /** The strip has stopped: commit the centred item and square it up on a cell. */
    const settle = useCallback(() => {
        window.clearTimeout(settleTimerRef.current);
        if (!interactingRef.current || touchingRef.current || dragRef.current) return;
        const el = scrollerRef.current;
        interactingRef.current = false;
        wheelRef.current = { accumulated: 0, target: null };
        setScrubbing(false);
        if (!el) return;

        const centred = centredIndex();
        let index = centred;
        // Stopped over pages that are not loaded yet: fall back to the nearest
        // loaded thumbnail rather than leave the strip and the photo disagreeing.
        const { windowStart, items } = latest.current;
        if (items.length > 0) {
            index = Math.min(Math.max(index, windowStart), windowStart + items.length - 1);
        }
        report(index);
        // Touch screens square up through CSS snapping, and a programmatic scroll
        // there would cut short a fling that is still coasting. A fine pointer has
        // no CSS snap, so it is done here — as is moving off unloaded placeholders.
        if (index !== centred || getComputedStyle(el).scrollSnapType === 'none') {
            scrollToIndex(index, 'smooth');
        }
    }, [centredIndex, report, scrollToIndex, setScrubbing]);

    const scheduleSettle = useCallback(() => {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = window.setTimeout(settle, SETTLE_MS);
    }, [settle]);

    /** Marks the start of a user gesture on the strip. */
    const beginInteraction = useCallback(() => {
        window.clearTimeout(settleTimerRef.current);
        // The user grabbing the strip stops any glide the strip itself started.
        endProgrammatic();
        interactingRef.current = true;
        // Re-arm so the first centred item of this gesture is compared afresh
        // against what the photo actually shows.
        reportedIdRef.current = null;
        // No tick for the cell the gesture starts on.
        tickIndexRef.current = centredIndex();
    }, [centredIndex, endProgrammatic]);

    // Measure before paint so the first frame is already centred.
    useLayoutEffect(() => {
        const el = scrollerRef.current;
        if (!el) return;
        setViewportWidth(el.clientWidth);
        const observer = new ResizeObserver(() => {
            setViewportWidth(el.clientWidth);
            updateRange();
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, [updateRange]);

    // The window grew or slid: the rendered range may need cells it did not have.
    const prevTotalRef = useRef(total);
    useLayoutEffect(() => {
        const shrank = total < prevTotalRef.current;
        prevTotalRef.current = total;
        // The window dropped its far end out from under the strip. The browser clamps
        // scrollLeft to the new end and fires a scroll event nobody made; taken for a
        // scrub, it would swap the open photo for the window's last item. Ignore it,
        // and re-arm the follow effect so the strip re-centres if the item comes back.
        const at = Math.max(tickIndexRef.current, reportedIndexRef.current);
        if (shrank && at > total - 1) {
            beginProgrammatic();
            reportedIdRef.current = null;
        }
        updateRange();
    }, [total, viewportWidth, updateRange, beginProgrammatic]);

    // Native listeners: touchstart and wheel must be non-React to be passive/active
    // as needed, and the scroll handler runs once per frame.
    useEffect(() => {
        const el = scrollerRef.current;
        if (!el) return;

        /** A scroll event since the last frame that the strip did not start. */
        let userScrolled = false;

        const onScroll = () => {
            // Classified when the event fires, not in the frame callback: an instant
            // jump's scrollend arrives before that frame and clears the programmatic
            // flag, which made the strip's own jump look like the user's.
            if (programmaticRef.current) {
                window.clearTimeout(programmaticTimerRef.current);
                programmaticTimerRef.current = window.setTimeout(endProgrammatic, SETTLE_MS);
            }
            else {
                userScrolled = true;
            }
            if (rafRef.current !== undefined) return;
            rafRef.current = requestAnimationFrame(() => {
                rafRef.current = undefined;
                updateRange();
                // Tracked on every frame, programmatic ones included, so a gesture's
                // first frame compares against where the strip really is.
                const centred = centredIndex();
                const crossed = centred !== tickIndexRef.current;
                tickIndexRef.current = centred;
                if (!userScrolled) return;
                userScrolled = false;
                interactingRef.current = true;
                setScrubbing(true);
                // A detent tick each time the user drags or flings onto a new cell.
                // A no-op where the Vibration API is missing (iOS Safari, desktop).
                if (crossed) navigator.vibrate?.(12);
                report(centred);
                if (!touchingRef.current && !dragRef.current) scheduleSettle();
            });
        };

        const onTouchStart = () => {
            touchingRef.current = true;
            wheelRef.current = { accumulated: 0, target: null };
            beginInteraction();
        };
        const onTouchEnd = () => {
            touchingRef.current = false;
            // A fling keeps firing scroll events, which push this back; a tap that
            // never scrolled settles straight away.
            scheduleSettle();
        };

        /**
         * The wheel steps exactly one thumbnail at a time, on either axis.
         *
         * Adding the raw delta to scrollLeft skipped items: one mouse notch is ~100px
         * on Windows, about two cells. Each event now moves at most one cell, and
         * small deltas (trackpads, high-resolution wheels) add up until they are
         * worth one. Steps count from where the last one was heading, not from
         * scrollLeft, so quick notches during a glide are not lost.
         */
        const onWheel = (e: WheelEvent) => {
            const delta = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
            if (delta === 0) return;
            e.preventDefault();
            beginInteraction();
            const wheel = wheelRef.current;
            // Lines or pages (Firefox, some mice) are always a full notch.
            const amount = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? delta : Math.sign(delta) * WHEEL_STEP_PX;
            if (Math.sign(amount) !== Math.sign(wheel.accumulated)) wheel.accumulated = 0;
            wheel.accumulated += amount;
            if (Math.abs(wheel.accumulated) >= WHEEL_STEP_PX) {
                const direction = Math.sign(wheel.accumulated);
                wheel.accumulated = 0;
                const { total } = latest.current;
                const from = wheel.target ?? centredIndex();
                const target = Math.min(Math.max(from + direction, 0), total - 1);
                wheel.target = target;
                el.scrollTo({ left: target * CELL, behavior: 'smooth' });
            }
            scheduleSettle();
        };

        // Older Safari has no scrollend; the debounce above covers it.
        const onScrollEnd = () => {
            if (programmaticRef.current) endProgrammatic();
            else if (!touchingRef.current && !dragRef.current) settle();
        };

        el.addEventListener('scroll', onScroll, { passive: true });
        el.addEventListener('touchstart', onTouchStart, { passive: true });
        el.addEventListener('touchend', onTouchEnd, { passive: true });
        el.addEventListener('touchcancel', onTouchEnd, { passive: true });
        el.addEventListener('wheel', onWheel, { passive: false });
        el.addEventListener('scrollend', onScrollEnd);
        return () => {
            el.removeEventListener('scroll', onScroll);
            el.removeEventListener('touchstart', onTouchStart);
            el.removeEventListener('touchend', onTouchEnd);
            el.removeEventListener('touchcancel', onTouchEnd);
            el.removeEventListener('wheel', onWheel);
            el.removeEventListener('scrollend', onScrollEnd);
            if (rafRef.current !== undefined) cancelAnimationFrame(rafRef.current);
            window.clearTimeout(settleTimerRef.current);
            window.clearTimeout(programmaticTimerRef.current);
        };
    }, [beginInteraction, centredIndex, endProgrammatic, report, scheduleSettle, settle, setScrubbing, updateRange]);

    // Leaving mid-scrub must not leave the lightbox stuck in its scrubbing mode.
    useEffect(() => () => setScrubbing(false), [setScrubbing]);

    // Mouse drag. Touch is left to native scrolling.
    const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.pointerType !== 'mouse' || e.button !== 0) return;
        const el = scrollerRef.current;
        if (!el) return;
        beginInteraction();
        wheelRef.current = { accumulated: 0, target: null };
        dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startScroll: el.scrollLeft, moved: false };
    };
    const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        const el = scrollerRef.current;
        if (!drag || !el || e.pointerId !== drag.pointerId) return;
        const dx = e.clientX - drag.startX;
        if (!drag.moved) {
            if (Math.abs(dx) < DRAG_SLOP_PX) return;
            drag.moved = true;
            // Captured only once it is a drag, so a plain click still reaches the
            // thumbnail under the pointer.
            el.setPointerCapture(e.pointerId);
        }
        el.scrollLeft = drag.startScroll - dx;
    };
    const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        dragRef.current = null;
        suppressClickRef.current = drag.moved;
        if (drag.moved) scheduleSettle();
        else interactingRef.current = false;
    };

    const handleThumbClick = useCallback(
        (id: string) => {
            if (suppressClickRef.current) {
                suppressClickRef.current = false;
                return;
            }
            // A tap is a jump, not a scrub: let the sync effect below glide the strip
            // to it without reporting the thumbnails it passes.
            window.clearTimeout(settleTimerRef.current);
            interactingRef.current = false;
            setScrubbing(false);
            latest.current.onSelect(id);
        },
        [setScrubbing]
    );

    /**
     * Follow `currentId` when something other than the strip changed it.
     *
     * Also re-runs when the current item's *index* changes without its id doing so
     * (pages landing around it), so the highlight stays under the centre line.
     */
    useLayoutEffect(() => {
        const el = scrollerRef.current;
        if (!el || currentIndex < 0 || viewportWidth === 0) return;
        if (interactingRef.current) return;
        // The strip reported this item itself and it has not moved since: the strip
        // is already there, or CSS snapping is taking it there. Scrolling now could
        // only interrupt a fling.
        if (currentId === reportedIdRef.current && currentIndex === reportedIndexRef.current) return;
        reportedIdRef.current = currentId;
        reportedIndexRef.current = currentIndex;
        const distance = Math.abs(el.scrollLeft - currentIndex * CELL);
        // First paint, or a jump too far to animate meaningfully: go straight there.
        const instant = !hasCenteredRef.current || distance > viewportWidth * 3;
        hasCenteredRef.current = true;
        scrollToIndex(currentIndex, instant ? 'instant' : 'smooth');
        // An instant jump moved scrollLeft synchronously; render its cells in this
        // commit rather than a frame later via the scroll event.
        if (instant) updateRange();
    }, [currentId, currentIndex, viewportWidth, scrollToIndex, updateRange]);

    // Page in more as the rendered range nears either loaded edge.
    useEffect(() => {
        if (range.last < range.first) return;
        if (hasMore && !isLoadingMore && range.last >= total - LOAD_AHEAD) onLoadMore?.();
        if (hasPrevious && !isLoadingPrevious && range.first <= windowStart + LOAD_AHEAD) onLoadPrevious?.();
    }, [range, total, windowStart, hasMore, isLoadingMore, onLoadMore, hasPrevious, isLoadingPrevious, onLoadPrevious]);

    const cells: React.ReactNode[] = [];
    for (let g = range.first; g <= range.last; g++) {
        const item = items[g - windowStart];
        const left = side + g * CELL;
        if (item) {
            cells.push(
                <FilmstripThumb
                    key={item.id}
                    item={item}
                    left={left}
                    isCurrent={item.id === currentId}
                    src={thumbnailSrc?.(item.id)}
                    onClick={handleThumbClick}
                />
            );
        }
        else {
            cells.push(
                <div
                    key={`placeholder-${g}`}
                    className="absolute top-2 rounded-sm bg-white/10 snap-center"
                    style={{ left: left + GAP / 2, width: THUMB, height: THUMB }}
                />
            );
        }
    }

    return (
        <div
            ref={scrollerRef}
            role="listbox"
            aria-label="Filmstrip"
            aria-orientation="horizontal"
            className="relative w-full flex-shrink-0 overflow-x-auto overflow-y-hidden hide-scrollbar overscroll-x-contain select-none [@media(pointer:coarse)]:[scroll-snap-type:x_mandatory]"
            style={{
                height: `calc(${FILMSTRIP_HEIGHT}px + env(safe-area-inset-bottom, 0px))`,
                // Horizontal pans scroll the strip; vertical ones are left alone so they
                // do not fight the photo's swipe-to-dismiss.
                touchAction: 'pan-x',
            }}
            // No focus (and no focus ring) on a thumbnail from a click or the start
            // of a drag; the lightbox's own arrow keys drive navigation.
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
        >
            <div className="relative h-full" style={{ width: side * 2 + total * CELL }}>
                {cells}
            </div>
        </div>
    );
}

interface FilmstripThumbProps {
    item: FilmstripItem;
    left: number;
    isCurrent: boolean;
    /** Caller-supplied URL; when absent the CDN key (with its srcset) is used. */
    src?: string;
    onClick: (id: string) => void;
}

const FilmstripThumb = memo(function FilmstripThumb({ item, left, isCurrent, src, onClick }: FilmstripThumbProps) {
    // The smallest ladder rung may be missing for older items; fall back to the
    // canonical thumbnail, which always exists (see GalleryItem).
    const [srcSetFailed, setSrcSetFailed] = useState(false);
    const background = item.blurHash ? blurhashAverageColor(item.blurHash) : null;
    const resolvedSrc = src ?? (item.thumbnailKey ? thumbnailUrlFromKey(item.thumbnailKey, item.id) : undefined);
    const srcSet = !src && !srcSetFailed ? thumbnailSrcSet(item.thumbnailKey ?? null) : undefined;

    return (
        <button
            type="button"
            role="option"
            aria-selected={isCurrent}
            aria-label="Show this item"
            tabIndex={-1}
            onClick={() => onClick(item.id)}
            className={`absolute top-2 overflow-hidden rounded-sm snap-center transition-[opacity,box-shadow] duration-150 ${
                isCurrent ? 'opacity-100 ring-2 ring-white' : 'opacity-60 hover:opacity-90'
            }`}
            style={{
                left: left + GAP / 2,
                width: THUMB,
                height: THUMB,
                backgroundColor: background ?? 'rgba(255,255,255,0.1)',
            }}
        >
            {resolvedSrc && (
                <img
                    src={resolvedSrc}
                    srcSet={srcSet}
                    sizes={`${THUMB}px`}
                    // Same CORS mode as the grid, so its cached CDN thumbnails are reused.
                    crossOrigin={CDN_CONFIGURED && !src ? 'anonymous' : undefined}
                    alt=""
                    decoding="async"
                    draggable={false}
                    onError={() => setSrcSetFailed(true)}
                    className="w-full h-full object-cover pointer-events-none"
                />
            )}
        </button>
    );
});
