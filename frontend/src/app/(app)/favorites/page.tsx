'use client';

import { useQuery } from '@tanstack/react-query';
import { getSystemCollectionRef } from '@/lib/api/collections';
import { queryKeys } from '@/lib/queries/keys';
import { CollectionDetailView } from '@/components/collections/CollectionDetailView';
import { CenteredSpinner } from '@/components/ui/CenteredSpinner';

/**
 * The Favorites system collection, opened from the sidebar star. It is left out
 * of the collections list, so this is its only entry point.
 */
export default function FavoritesPage() {
    // The id never changes once the collection exists; the endpoint creates it on
    // first access, so a fresh install still resolves.
    const { data: ref, isError } = useQuery({
        queryKey: queryKeys.collections.favoritesRef(),
        queryFn: () => getSystemCollectionRef('favorites'),
        staleTime: Infinity,
    });

    if (ref) return <CollectionDetailView id={ref.id} />;
    if (isError) {
        return (
            <div className="flex items-center justify-center min-h-[50vh]">
                <p className="text-stone-500">Could not load Favorites</p>
            </div>
        );
    }
    return <CenteredSpinner />;
}
