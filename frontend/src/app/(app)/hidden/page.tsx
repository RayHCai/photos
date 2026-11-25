'use client';

import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { unlockHidden, clearHiddenPin } from '@/lib/api/collections';
import { ApiError } from '@/lib/api/client';
import { useAutoSubmit } from '@/lib/hooks/useAutoSubmit';
import { Eye } from 'lucide-react';
import { useHidden } from '@/lib/hooks/useHidden';
import { useHiddenCollection } from '@/lib/hooks/useCollections';
import { useMediaSelection } from '@/lib/hooks/useMediaSelection';
import { useEscapeKey } from '@/lib/hooks/useEscapeKey';
import { PhotoGallery } from '@/components/gallery/PhotoGallery';
import { IconButton } from '@/components/ui/IconButton';

export default function HiddenPage() {
    // null = still checking the stored PIN (or that none is configured).
    const [unlocked, setUnlocked] = useState<boolean | null>(null);
    const queryClient = useQueryClient();
    useEffect(() => {
        // An empty PIN only passes when the server has no HIDDEN_PIN set.
        unlockHidden('').then(() => setUnlocked(true), () => setUnlocked(false));
        // Leaving the page forgets the PIN and drops the loaded items, so every
        // visit asks again and nothing hidden lingers in the cache.
        return () => {
            clearHiddenPin();
            queryClient.removeQueries({ queryKey: ['collections', 'hidden'] });
        };
    }, [queryClient]);
    if (!unlocked) return unlocked === null ? null : <PinPrompt onUnlock={() => setUnlocked(true)} />;
    return <HiddenGallery />;
}

// Mirrors LoginForm: one field, Enter submits, error text underneath.
function PinPrompt({ onUnlock }: { onUnlock: () => void }) {
    const [pin, setPin] = useState('');
    const [error, setError] = useState('');

    const attempt = async (value: string) => {
        markTried(value);
        setError('');
        try {
            await unlockHidden(value);
            onUnlock();
        }
        catch (err) {
            setError(err instanceof ApiError && err.status === 429 ? err.message : 'Wrong PIN');
        }
    };
    const markTried = useAutoSubmit(pin, attempt);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (pin) attempt(pin);
    };

    return (
        <div className="h-[100dvh] flex items-center justify-center bg-stone-50">
            <div className="w-full max-w-xs mx-4">
                <form onSubmit={handleSubmit} className="space-y-3">
                    <input
                        type="password"
                        inputMode="numeric"
                        autoComplete="off"
                        value={pin}
                        onChange={(e) => {
                            setPin(e.target.value); setError(''); 
                        }}
                        placeholder="PIN"
                        className="w-full px-3 py-2 text-sm bg-stone-50 border border-stone-200 rounded text-stone-900 placeholder-stone-400 focus:outline-none focus:ring-1 focus:ring-stone-400 focus:border-transparent transition-shadow"
                        autoFocus
                    />

                    {error && (
                        <p className="text-xs text-stone-700 font-medium">{error}</p>
                    )}
                </form>
            </div>
        </div>
    );
}

function HiddenGallery() {
    const {
        items: mediaItems,
        timeline,
        windowStart,
        isLoading,
        fetchNextPage,
        hasNextPage,
        isLoadingMore,
        fetchPreviousPage,
        hasPreviousPage,
        isLoadingPrevious,
        seekToIndex,
    } = useHiddenCollection();

    const { unhideItems } = useHidden();
    const selection = useMediaSelection();
    useEscapeKey(selection.clearSelection, selection.isSelecting);

    // useSystemCollection reports success and failure itself (optimistic update
    // plus rollback plus toast), so no local try/catch or toast is needed here.
    const handleUnhide = useCallback((ids: string[]) => {
        unhideItems(ids);
    }, [unhideItems]);

    return (
        <div className="h-[100dvh] flex flex-col">
            <div className="relative flex items-center justify-center gap-2 px-[30px] pt-5 sm:pt-3 pb-9">
                {selection.isSelecting && (
                    <div className="absolute right-[30px] top-1/2 -translate-y-1/2 z-10 flex items-center gap-0.5 h-9 bg-stone-100 rounded-lg px-2">
                        <span className="text-xs font-medium text-stone-500 tabular-nums mr-0.5">
                            {selection.count} selected
                        </span>
                        <IconButton
                            icon={Eye}
                            size="sm"
                            variant="ghost"
                            onClick={async () => {
                                await handleUnhide(Array.from(selection.selectedIds));
                                selection.clearSelection();
                            }}
                            title="Unhide selected"
                        />
                    </div>
                )}
            </div>

            <PhotoGallery
                items={mediaItems}
                isLoading={isLoading}
                selection={selection}
                emptyMessage="No hidden items"
                timeline={timeline}
                onLoadMore={fetchNextPage}
                hasMore={hasNextPage}
                isLoadingMore={isLoadingMore}
                onLoadPrevious={fetchPreviousPage}
                hasPrevious={hasPreviousPage}
                isLoadingPrevious={isLoadingPrevious}
                windowStart={windowStart}
                onSeekToIndex={seekToIndex}
            />
        </div>
    );
}
