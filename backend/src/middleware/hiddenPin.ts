import { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { secretEquals } from '../utils/crypto.js';

/**
 * Gates the Hidden folder behind HIDDEN_PIN, sent as the X-Hidden-Pin header.
 * Answers 403 rather than 401 so the client doesn't treat it as a lost session.
 */
export function hiddenPinOk(req: Request): boolean {
    return !env.HIDDEN_PIN || secretEquals(req.get('x-hidden-pin'), env.HIDDEN_PIN);
}

export function requireHiddenPin(req: Request, res: Response, next: NextFunction) {
    if (hiddenPinOk(req)) return next();
    res.status(403).json({ error: 'PIN required' });
}
