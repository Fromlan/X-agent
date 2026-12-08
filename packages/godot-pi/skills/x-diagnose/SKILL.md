---
name: x-diagnose
description: Disciplined bug/performance diagnosis loop for a single session. Use when debugging hard failures, regressions, or unexplained behavior.
---

# Diagnose

In one session, minimize the failing input and record expected and actual behavior. Rank plausible causes and test the cheapest discriminator first. Remove temporary probes, fix the confirmed cause, repeat the reproduction and add a regression test where possible.
