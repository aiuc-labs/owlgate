/** All supported connection protocols */
export type Protocol = 'ssh' | 'rdp' | 'smb' | 'vnc' | 'moonlight' | 'sftp' | 'ftp' | 'telnet' | 'postgres' | 'mysql' | 'web';

/**
 * Protocols that open a live remote session (tab). Web assets are deliberately excluded:
 * they open in a new browser tab through /r/<slug> instead of an in-app pane.
 */
export type SessionProtocol = Exclude<Protocol, 'web'> | 'split';
