import { Router } from 'express';
import { z } from 'zod';
import * as collectionsController from '../controllers/collections.controller.js';
import { authMiddleware } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { authRateLimiter } from '../middleware/rateLimiter.js';
import { requireHiddenPin } from '../middleware/hiddenPin.js';
import { ARCHIVE_TOKEN_PATTERN } from '../services/archiveProgress.service.js';

const router = Router();

router.use(authMiddleware);

router.get('/', collectionsController.list);

router.post(
    '/',
    validate({
        body: z.object({
            name: z.string().min(1).max(255),
            description: z.string().max(1000).optional(),
        }),
    }),
    collectionsController.create
);

router.post(
    '/membership',
    validate({
        body: z.object({
            mediaItemIds: z.array(z.string()).min(1).max(1000),
        }),
    }),
    collectionsController.membership
);

const itemPagination = validate({
    query: z.object({
        cursor: z.string().optional(),
        // Direct address for a timeline jump, so the windowed gallery can pull the
        // gap between here and the month it wants in parallel.
        offset: z.coerce.number().int().min(0).optional(),
        limit: z.coerce.number().min(1).max(500).optional(),
    }),
});

// Static segments must precede /:id or they are captured as an id.
router.get('/names', collectionsController.names);
router.get('/hidden/ids', collectionsController.getHiddenIds);
router.get('/favorites/ids', collectionsController.getFavoriteIds);
router.post('/hidden/unlock', authRateLimiter, requireHiddenPin, (_req, res) => { res.status(204).end(); });
router.get('/hidden', requireHiddenPin, itemPagination, collectionsController.getHidden);
router.get('/favorites', itemPagination, collectionsController.getFavorites);

router.get('/:id', itemPagination, collectionsController.getById);
router.get('/:id/timeline', collectionsController.getTimeline);

router.get(
    '/:id/events',
    validate({
        query: z.object({
            cursor: z.string().optional(),
            limit: z.coerce.number().int().min(1).max(100).optional(),
        }),
    }),
    collectionsController.events
);

router.get('/:id/events/:eventId/uploads', collectionsController.eventUploads);

router.post(
    '/:id/events/undo',
    validate({ body: z.object({ eventIds: z.array(z.string()).min(1).max(50) }) }),
    collectionsController.undoEvents
);

/** The whole album as one zip, reached by a form POST navigation. */
router.post(
    '/:id/archive',
    validate({
        body: z.object({
            progressToken: z.string().regex(ARCHIVE_TOKEN_PATTERN).optional(),
        }),
    }),
    collectionsController.archive
);

router.patch(
    '/:id',
    validate({
        body: z.object({
            name: z.string().min(1).max(255).optional(),
            description: z.string().max(1000).optional(),
            coverKey: z.string().optional(),
        }),
    }),
    collectionsController.update
);

router.delete('/:id', collectionsController.deleteOne);

router.post(
    '/:id/items',
    validate({
        body: z.object({
            mediaItemIds: z.array(z.string()).min(1),
        }),
    }),
    collectionsController.addItems
);

router.delete(
    '/:id/items',
    validate({
        body: z.object({
            mediaItemIds: z.array(z.string()).min(1),
        }),
    }),
    collectionsController.removeItems
);

export default router;
