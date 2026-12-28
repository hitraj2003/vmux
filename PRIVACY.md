# Privacy

Vmux keeps its workspace settings and task history on the computer. Provider state lives in separate profiles under `%USERPROFILE%\.vmux`. Agent browsing uses Chrome headless shell with its own profile in the same directory. Vmux downloads it from Google the first time an agent opens a page, and looks for a newer version about once a week.

When you use an agent, the configured provider CLI processes prompts, attachments, and workspace context according to its own settings and terms. Vmux lists and reads the Claude Code and Codex chats saved on the computer to show them; continuing one copies it into the Vmux profile. Pages opened by an agent receive normal browser traffic. Configured MCP servers may receive data when invoked. Review agent permissions before granting access to a workspace or browser page.
