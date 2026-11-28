'use client';

import { useParams } from 'next/navigation';
import { CollectionDetailView } from '@/components/collections/CollectionDetailView';

export default function CollectionDetailPage() {
    const params = useParams();
    return <CollectionDetailView id={params.id as string} />;
}
