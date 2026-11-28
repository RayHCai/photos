'use client';

import { memo, useState, useCallback, useMemo, type ReactNode } from 'react';
import { GalleryGrid } from './GalleryGrid';
import { MediaLightbox, type MediaLightboxProps } from '@/components/media/MediaLightbox';
import { EmptyState } from '@/components/ui/EmptyState';
import { useLightboxNavigation } from '@/lib/hooks/useLightboxNavigation';
import { groupByDate } from '@/lib/utils/groupByDate';
import type { MediaShellItem } from '@/lib/types/media';
import type { useMediaSelection } from '@/lib/hooks/useMediaSelection';

/** Navigation props built by PhotoGallery; the rest come from lightboxConfig. */
type LightboxProps = Pick<MediaLightboxProps, 'mediaId' | 'onClose' | 'onPrev' | 'onNext' | 'prevMediaId' | 'nextMediaId' | 'mediaType' | 'filmstrip'>;

/** Extra config forwarded to MediaLightbox (URL overrides, feature flags). */
export type LightboxConfig = Pick<MediaLightboxProps, 'showDelete' | 'showInfoPanel' | 'urlFns'>;

/**
 * Memoised because the open lightbox's filmstrip changes the current item up to
 * once a frame while scrubbing, and that state lives here. Every prop below is
 * already stable, so without this each scrub step reconciled the whole grid for
 * nothing.
 */
const MemoGalleryGrid = memo(GalleryGrid);

interface PhotoGalleryProps {
    items: MediaShellItem[];
    isLoading?: boolean;
    emptyMessage?: string;

    // Selection
    selection: ReturnType<typeof useMediaSelection>;

    // Favorite item IDs
    favoriteIds?: Set<string>;

    // Called when a user clicks the favorite star on an item
    onToggleFavorite?: (id: string, isFavorite: boolean) => void;

    // Custom thumbnail source (for shared links)
    thumbnailSrcFn?: (id: string) => string | undefined;

    // Custom lightbox renderer. Defaults to MediaLightbox.
    renderLightbox?: (props: LightboxProps) => ReactNode;

    /** Extra config forwarded to MediaLightbox (e.g. shared URL fns, hide delete). */
    lightboxConfig?: LightboxConfig;

    /** Override timeline data for the scrollbar (e.g. collection-scoped). */
    timeline?: import('@/lib/types/media').TimelineMonth[];

    /** Called when the grid scrolls near the end of the loaded items. */
    onLoadMore?: () => void;
    /** Whether a further page exists beyond what's currently loaded. */
    hasMore?: boolean;
    /** Whether a page fetch triggered by onLoadMore is in flight. */
    isLoadingMore?: boolean;
    /** Called when the grid scrolls near the start of the loaded window. */
    onLoadPrevious?: () => void;
    /** Whether a page exists above the loaded window (it slid down past it). */
    hasPrevious?: boolean;
    /** Whether a page fetch triggered by onLoadPrevious is in flight. */
    isLoadingPrevious?: boolean;
    /** Global index of the first loaded item; the window's absolute start. */
    windowStart?: number;
    /**
     * Loads the page holding a global item index directly. Lets the timeline jump
     * to a month far below the loaded range without walking every page to it.
     */
    onSeekToIndex?: (index: number) => Promise<void>;
}

export function PhotoGallery({
    items,
    isLoading,
    emptyMessage = 'No photos',
    selection,
    favoriteIds,
    onToggleFavorite,
    thumbnailSrcFn,
    renderLightbox,
    lightboxConfig,
    timeline,
    onLoadMore,
    hasMore,
    isLoadingMore,
    onLoadPrevious,
    hasPrevious,
    isLoadingPrevious,
    windowStart,
    onSeekToIndex,
}: PhotoGalleryProps) {
    const [lightboxId, setLightboxId] = useState<string | null>(null);

    /**
     * Grouped once, here, and passed down to GalleryGrid.
     *
     * Both components used to call groupByDate(items) independently — two separate
     * memo caches invalidated by the same input, so every change walked the whole
     * library twice.
     */
    const groups = useMemo(() => groupByDate(items), [items]);

    // The visual order the grid will render, which is what lightbox navigation and
    // shift-range selection must agree with.
    const visualItems = useMemo(() => groups.flatMap((g) => g.items), [groups]);

    const { onPrev, onNext, prevMediaId, nextMediaId } = useLightboxNavigation(
        visualItems,
        lightboxId,
        setLightboxId
    );

    const orderedIds = useMemo(() => visualItems.map((i) => i.id), [visualItems]);

    /**
     * id -> visual index, built once per ordering change.
     *
     * Range selection and touch drag-paint previously called
     * `orderedIds.indexOf(...)` — twice per touchmove event, each a linear scan of
     * the entire library. At 50k items that is 100k string comparisons per frame,
     * which is why the selection highlight lagged hundreds of milliseconds behind
     * the finger.
     */
    const indexById = useMemo(() => {
        const map = new Map<string, number>();
        orderedIds.forEach((id, i) => map.set(id, i));
        return map;
    }, [orderedIds]);

    const handleItemSelect = useCallback(
        (id: string, e: React.MouseEvent) => {
            selection.handleSelect(id, orderedIds, indexById, e);
        },
        [selection, orderedIds, indexById]
    );

    /**
     * Stable identity, because this prop is the one that reaches every cell.
     *
     * It used to be an inline arrow. GalleryRow, RowItem and GalleryItem are all
     * memoized, and all three compare this prop — so a new closure per render made every
     * one of them miss, and the row's own `useCallback` for the per-item click handler
     * was invalidated too. The result was that every render of this component fully
     * reconciled every visible cell: a hundred of them at six columns, on every selection
     * toggle, every favourite, every window slide.
     */
    const handleItemClick = useCallback((id: string) => setLightboxId(id), []);

    // Bridge the touch drag-select gesture (resolved in GalleryGrid) to the
    // selection paint API. Stable across renders as long as the selection methods
    // and visual order hold, so listeners are not re-registered mid-gesture.
    const { beginDrag, updateDrag, endDrag } = selection;
    const dragSelect = useMemo(
        () => ({
            begin: (id: string) => beginDrag(id),
            update: (id: string) => updateDrag(id, orderedIds, indexById),
            end: () => endDrag(),
        }),
        [beginDrag, updateDrag, endDrag, orderedIds, indexById]
    );

    /**
     * The filmstrip scrubs the same window the grid shows, and pages it in the same
     * way. Laid out by global index (windowStart + visual position), matching the
     * grid's leading-space model, so page evictions never shift a thumbnail.
     */
    const filmstrip = useMemo(
        () => ({
            items: visualItems,
            windowStart,
            onSelect: setLightboxId,
            onLoadMore,
            hasMore,
            isLoadingMore,
            onLoadPrevious,
            hasPrevious,
            isLoadingPrevious,
        }),
        [visualItems, windowStart, onLoadMore, hasMore, isLoadingMore, onLoadPrevious, hasPrevious, isLoadingPrevious]
    );

    /**
     * The grid stops paging while the lightbox is open.
     *
     * Its edge lookahead is measured from its own (now hidden) viewport. Once the
     * filmstrip has scrubbed the window a few pages away, the grid's visible rows are
     * evicted, it asks for the page above them, that evicts the page the filmstrip is
     * on, the filmstrip asks for it back — and the two ping-pong forever.
     */
    const lightboxOpen = lightboxId !== null;

    if (isLoading || items.length === 0) {
        return <EmptyState isLoading={isLoading} message={emptyMessage} />;
    }

    const currentItem = lightboxId ? visualItems.find((i) => i.id === lightboxId) : null;

    const lightboxProps: LightboxProps | null = lightboxId
        ? {
            mediaId: lightboxId,
            onClose: () => setLightboxId(null),
            onPrev,
            onNext,
            prevMediaId,
            nextMediaId,
            mediaType: currentItem?.type,
            filmstrip,
        }
        : null;

    return (
        <>
            {/* No text selection: a drag or long press picked up the date headers. */}
            <div className="flex-1 min-h-0 select-none">
                <MemoGalleryGrid
                    groups={groups}
                    onItemClick={handleItemClick}
                    selectedIds={selection.selectedIds}
                    isSelecting={selection.isSelecting}
                    favoriteIds={favoriteIds}
                    onToggleFavorite={onToggleFavorite}
                    onItemSelect={handleItemSelect}
                    thumbnailSrcFn={thumbnailSrcFn}
                    timeline={timeline}
                    dragSelect={dragSelect}
                    onLoadMore={lightboxOpen ? undefined : onLoadMore}
                    hasMore={hasMore}
                    isLoadingMore={isLoadingMore}
                    onLoadPrevious={lightboxOpen ? undefined : onLoadPrevious}
                    hasPrevious={hasPrevious}
                    isLoadingPrevious={isLoadingPrevious}
                    windowStart={windowStart}
                    onSeekToIndex={onSeekToIndex}
                />
            </div>

            {lightboxProps &&
                (renderLightbox ? (
                    renderLightbox(lightboxProps)
                ) : (
                    <MediaLightbox
                        {...lightboxProps}
                        {...lightboxConfig}
                    />
                ))}
        </>
    );
}
