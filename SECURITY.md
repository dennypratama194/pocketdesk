# Security policy

## Reporting a vulnerability

Please report security issues privately through the repository's **Security** tab using GitHub's private vulnerability reporting feature, if enabled.

Do **not** post working exploits, credentials, API keys, sensitive user text, or security findings with active risk in a public GitHub issue.

If private vulnerability reporting is not available, open a public issue requesting a private contact channel **without including vulnerability details**.

## Security and privacy considerations

Pocketdesk is a local Chrome extension. It sends Anthropic's API **only the text you select and choose to fix or rewrite**. If you turn on **Underline mistakes as I type** (off by default), it also sends the paragraphs you type or paste when you pause. API credentials are stored in Chrome's local extension storage and used by its background worker.

Using a personal API key can incur usage charges. Keep your API key private and configure billing controls in your Anthropic account.

Pocketdesk works on many websites via its content script. Only use it with text you are permitted to send to an external AI provider.

