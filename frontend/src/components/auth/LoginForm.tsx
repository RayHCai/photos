'use client';

import { useState } from 'react';
import { useAuth } from '@/lib/hooks/useAuth';
import { ApiError } from '@/lib/api/client';
import { useAutoSubmit } from '@/lib/hooks/useAutoSubmit';

export function LoginForm() {
    const { login } = useAuth();
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');

    const attempt = async (value: string) => {
        markTried(value);
        setError('');

        try {
            await login(value);
        }
        catch (err) {
            if (err instanceof ApiError) {
                setError(err.message);
            }
            else {
                setError('Something went wrong');
            }
        }
    };
    const markTried = useAutoSubmit(password, attempt);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (password) attempt(password);
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-stone-50">
            <div className="w-full max-w-xs mx-4">
                <form onSubmit={handleSubmit} className="space-y-3">
                    <input
                        type="password"
                        value={password}
                        onChange={(e) => {
                            setPassword(e.target.value); setError(''); 
                        }}
                        placeholder="Password"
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
