// hosted — weights that run in a process of their own, so their native work
// never holds the daemon's thread and two of them run at once.

export { Hosted, type HostedOpts } from "./hosted"
