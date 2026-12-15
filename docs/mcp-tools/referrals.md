# MCP tools: referrals (Phase 4)

| Tool                 | Kind  | What it does                                                                                              |
| -------------------- | ----- | --------------------------------------------------------------------------------------------------------- |
| `referrals_jobs`     | read  | Open public jobs open for referral                                                                        |
| `referrals_mine`     | read  | Your referrals, plain status, bonus state, bonus rules                                                    |
| `referrals_rules`    | read  | Bonus rules                                                                                               |
| `referrals_list`     | read  | All referrals (Magnet Admin, Recruiter); names follow blind mode                                          |
| `referral_create`    | write | Refer a person; `consent` must be true; same answer whether or not they are known; `dry_run` default true |
| `referral_bonus_set` | write | pending, eligible, not_eligible (Magnet Admin, Recruiter); `paid` and your own referrals are refused      |
