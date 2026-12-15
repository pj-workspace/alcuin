// Mirrors server credential patterns. Configured server secrets are unavailable in the browser.
export function credentialValue(value: string) {
  return /-----BEGIN|ssh-(?:rsa|ed25519)|\b(?:AKIA|ASIA)[A-Z0-9]{16}|\bAIza[\w-]{30,}/.test(value)
    || /\b(?:ghp|github_pat|xox[baprs]|pk|sk)[_-][\w-]+|\b\w+:\/\/[^\s/][^\s/:]*:[^\s/]+@|\beyJ[\w-]+\.eyJ[\w-]+\./i.test(value)
    || /\bbearer\s+\S|\b(?:password|passwd|passphrase|credential|secret|api[ _-]?key|private[ _-]?key|token|authorization|otp|pin)\b["']?\s*(?:[:=]|\bis\b)/i.test(value)
    || /(?:密码|口令|凭据|密钥|令牌|验证码|憑證|密碼|金鑰)\s*(?:[:：=]|是|为)/.test(value)
    || /^[^\s]*[-_](?:password|passwd|passphrase|secret)$/i.test(value);
}
