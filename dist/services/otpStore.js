"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.otpStore = void 0;
class OtpStore {
    store = new Map();
    requestHistory = new Map();
    /**
     * Check if rate limited (max 5 requests per hour per email)
     */
    isRateLimited(email) {
        const key = email.toLowerCase().trim();
        const now = Date.now();
        const oneHourAgo = now - 60 * 60 * 1000;
        const timestamps = (this.requestHistory.get(key) || []).filter((t) => t > oneHourAgo);
        this.requestHistory.set(key, timestamps);
        return timestamps.length >= 5;
    }
    /**
     * Generate a 6-digit verification code with 10 minutes validity
     */
    generateOtp(email) {
        const key = email.toLowerCase().trim();
        const now = Date.now();
        // Record request timestamp for rate limiting
        const history = this.requestHistory.get(key) || [];
        history.push(now);
        this.requestHistory.set(key, history);
        // 6-digit random code
        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = now + 10 * 60 * 1000; // 10 minutes
        this.store.set(key, {
            email: key,
            otp,
            expiresAt,
            attempts: 0,
            createdAt: now,
        });
        return otp;
    }
    /**
     * Verify provided OTP
     */
    verifyOtp(email, otp) {
        const key = email.toLowerCase().trim();
        const entry = this.store.get(key);
        if (!entry) {
            return {
                valid: false,
                reason: 'No active OTP found for this email. Please request a new OTP.',
            };
        }
        if (Date.now() > entry.expiresAt) {
            this.store.delete(key);
            return {
                valid: false,
                reason: 'The verification OTP has expired (10 minutes limit). Please request a new one.',
            };
        }
        if (entry.attempts >= 3) {
            this.store.delete(key);
            return {
                valid: false,
                reason: 'Too many incorrect attempts. For security, please request a new OTP.',
            };
        }
        if (entry.otp !== otp.trim()) {
            entry.attempts += 1;
            return {
                valid: false,
                reason: `Incorrect OTP. You have ${3 - entry.attempts} attempt(s) remaining.`,
            };
        }
        // OTP verified successfully -> clear one-time use token
        this.store.delete(key);
        return { valid: true };
    }
    /**
     * Get active OTP for dev mode display/testing
     */
    getActiveOtp(email) {
        const key = email.toLowerCase().trim();
        const entry = this.store.get(key);
        if (entry && Date.now() <= entry.expiresAt) {
            return entry.otp;
        }
        return null;
    }
}
exports.otpStore = new OtpStore();
exports.default = exports.otpStore;
