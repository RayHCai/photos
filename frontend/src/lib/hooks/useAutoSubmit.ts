import { useEffect, useRef } from 'react';

/**
 * Calls `submit` once typing pauses for `delayMs`, so a correct password or PIN
 * unlocks without pressing Enter. Each value is tried at most once, which keeps
 * a pause on a wrong value from spending more than one rate-limited attempt.
 */
export function useAutoSubmit(value: string, submit: (value: string) => void, delayMs = 600) {
    const lastTried = useRef('');
    const submitRef = useRef(submit);
    submitRef.current = submit;

    useEffect(() => {
        if (!value || value === lastTried.current) return;
        const t = setTimeout(() => {
            lastTried.current = value;
            submitRef.current(value);
        }, delayMs);
        return () => clearTimeout(t);
    }, [value, delayMs]);

    /** Marks a value as tried, for submits that happen another way (Enter). */
    return (tried: string) => {
        lastTried.current = tried; 
    };
}
