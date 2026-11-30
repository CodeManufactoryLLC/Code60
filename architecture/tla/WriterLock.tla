------------------------------ MODULE WriterLock ------------------------------
(***************************************************************************)
(* Model of lockPrivateState in src/platform/private-state.ts (the default *)
(* reclaiming mode).  Each process creates <root>/.writer with mkdir and   *)
(* then writes a uniquely named owner file inside it.  A later process may *)
(* reclaim an empty directory after a 250 ms grace window, or take over a  *)
(* directory whose single owner is verified dead.                          *)
(*                                                                         *)
(* Every filesystem call is one atomic step, and steps of different        *)
(* processes interleave freely.  All calls address the lock by path, so a  *)
(* call acts on whichever directory is at the path when it runs.           *)
(*                                                                         *)
(* What is abstracted:                                                     *)
(*   - isLockOwnerDead is a sound oracle: it reports dead only for a       *)
(*     process that has really exited.  PID reuse, socket probes and the   *)
(*     legacy owner format are not modeled.                                *)
(*   - Directory identity (dev, ino) is a fresh number per mkdir, so inode *)
(*     reuse is not modeled.  mtime is a version bumped on every entry     *)
(*     change.                                                             *)
(*   - reclaimStale:false callers are not modeled.                         *)
(*   - Each process makes one acquisition attempt and may crash.           *)
(*                                                                         *)
(* Configurations, all run by `npm run tla:check` (scripts/tla.mjs), which  *)
(* CI runs when this directory, the runner or private-state.ts changes:    *)
(*                                                                         *)
(*   WriterLock_fix     the current code, with the post-write ownership    *)
(*                      check; MutualExclusion must hold.                  *)
(*   WriterLock_stall   the design before that check, two processes;       *)
(*                      kept as a counterexample, MutualExclusion fails.   *)
(*   WriterLock_orphan  the design before that check, one crash and two    *)
(*                      reclaimers; kept as a counterexample, it fails     *)
(*                      even when the grace window is long enough.         *)
(*   WriterLock_timed   the design before that check, two processes and a  *)
(*                      grace window that is long enough; holds.           *)
(*                                                                         *)
(* The regression tests in src/platform/private-state-race.test.ts replay  *)
(* the stall and orphan traces against the real filesystem code.           *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
  Procs,          \* process identities; each is one process incarnation
  MaxCrashes,     \* how many processes may crash during a behavior
  FastWriters,    \* TRUE: the grace window always outlasts a live process's
                  \*       transient window on the directory being reclaimed
  PostWriteCheck  \* TRUE: the current code (re-read the directory after
                  \*       writing the owner file, back off unless sole owner)
                  \* FALSE: the design before that check

ASSUME /\ IsFiniteSet(Procs)
       /\ MaxCrashes \in Nat
       /\ FastWriters \in BOOLEAN
       /\ PostWriteCheck \in BOOLEAN

VARIABLES
  dirId,    \* identity of the directory at the lock path; NoDir when absent
  dirVer,   \* mtime stand-in: bumped whenever the directory's entries change
  owners,   \* processes whose owner file is in the current directory
  nextId,   \* next fresh directory identity
  crashes,  \* crashes so far
  pc,       \* control state of each process
  attempt,  \* loop counter of the acquisition loop (private-state.ts:721)
  seen,     \* [id, ver] from the first stat of an existing lock (line 733)
  re,       \* [id, ver] from the recheck after the grace window (line 754)
  snap,     \* entries returned by the most recent readdir
  mine,     \* directoryIdentity captured after mkdir succeeded (line 803)
  touched   \* directory this process last created or emptied

fs    == <<dirId, dirVer, owners, nextId>>
local == <<attempt, seen, re, snap, mine, touched>>
vars  == <<fs, local, crashes, pc>>

NoDir == 0

\* Windows in which a live process has left the directory empty and its next
\* call is expected within the grace window (EMPTY_LOCK_GRACE_MS).
Transient == {"verify", "writeOwner", "rmdirDead", "relRmdir"}

Terminal == {"failed", "released", "wedged", "crashed"}

Goto(p, label) == pc' = [pc EXCEPT ![p] = label]

\* Lines 777-780: exactly one owner entry is required, and only on the first
\* two passes of the loop.
Classify(p, entries) ==
  IF attempt[p] > 1 \/ Cardinality(entries) # 1 THEN "failed" ELSE "readOwner"

Target(p) == CHOOSE o \in snap[p] : TRUE

RemoveDir == /\ dirId' = NoDir
             /\ dirVer' = 0
             /\ UNCHANGED <<owners, nextId>>

-------------------------------------------------------------------------------
Init ==
  /\ dirId = NoDir
  /\ dirVer = 0
  /\ owners = {}
  /\ nextId = 1
  /\ crashes = 0
  /\ pc = [p \in Procs |-> "idle"]
  /\ attempt = [p \in Procs |-> 0]
  /\ seen = [p \in Procs |-> [id |-> NoDir, ver |-> 0]]
  /\ re = [p \in Procs |-> [id |-> NoDir, ver |-> 0]]
  /\ snap = [p \in Procs |-> {}]
  /\ mine = [p \in Procs |-> NoDir]
  /\ touched = [p \in Procs |-> NoDir]

Start(p) ==
  /\ pc[p] = "idle"
  /\ Goto(p, "mkdir")
  /\ UNCHANGED <<fs, local, crashes>>

\* Line 723: createPrivateDirectory(lock).
Mkdir(p) ==
  /\ pc[p] = "mkdir"
  /\ IF dirId = NoDir
       THEN /\ dirId' = nextId
            /\ nextId' = nextId + 1
            /\ dirVer' = 0
            /\ touched' = [touched EXCEPT ![p] = nextId]
            /\ Goto(p, "verify")
            /\ UNCHANGED owners
       ELSE /\ Goto(p, "stat1")
            /\ UNCHANGED <<fs, touched>>
  /\ UNCHANGED <<attempt, seen, re, snap, mine, crashes>>

\* Line 733: verifyPrivatePath(lock) on an existing lock.
Stat1(p) ==
  /\ pc[p] = "stat1"
  /\ IF dirId = NoDir
       THEN /\ Goto(p, "failed")
            /\ UNCHANGED seen
       ELSE /\ seen' = [seen EXCEPT ![p] = [id |-> dirId, ver |-> dirVer]]
            /\ Goto(p, "readdir1")
  /\ UNCHANGED <<fs, attempt, re, snap, mine, touched, crashes>>

\* Line 738: readdir(lock).
Readdir1(p) ==
  /\ pc[p] = "readdir1"
  /\ IF dirId = NoDir
       THEN /\ Goto(p, "failed")
            /\ UNCHANGED snap
       ELSE /\ snap' = [snap EXCEPT ![p] = owners]
            /\ Goto(p, IF owners = {} /\ attempt[p] = 0
                         THEN "grace"
                         ELSE Classify(p, owners))
  /\ UNCHANGED <<fs, attempt, seen, re, mine, touched, crashes>>

\* Lines 746-751: wait until the empty directory is at least 250 ms old.
\* Without FastWriters the wait can end while a live process is still between
\* two calls on that directory.
Grace(p) ==
  /\ pc[p] = "grace"
  /\ FastWriters =>
       ~\E q \in Procs \ {p} : pc[q] \in Transient /\ touched[q] = seen[p].id
  /\ Goto(p, "stat2")
  /\ UNCHANGED <<fs, local, crashes>>

\* Line 754: verifyPrivatePath(lock) again.
Stat2(p) ==
  /\ pc[p] = "stat2"
  /\ IF dirId = NoDir
       THEN /\ Goto(p, "failed")
            /\ UNCHANGED re
       ELSE /\ re' = [re EXCEPT ![p] = [id |-> dirId, ver |-> dirVer]]
            /\ Goto(p, "readdir2")
  /\ UNCHANGED <<fs, attempt, seen, snap, mine, touched, crashes>>

\* Lines 755-765: readdir(lock) again and compare with the first look.
Readdir2(p) ==
  /\ pc[p] = "readdir2"
  /\ IF dirId = NoDir
       THEN /\ Goto(p, "failed")
            /\ UNCHANGED snap
       ELSE /\ snap' = [snap EXCEPT ![p] = owners]
            /\ Goto(p, IF owners = {} /\ re[p] = seen[p]
                         THEN "rmdirEmpty"
                         ELSE Classify(p, owners))
  /\ UNCHANGED <<fs, attempt, seen, re, mine, touched, crashes>>

\* Line 767 (empty reclaim) and line 800 (after unlinking a dead owner):
\* rmdir(lock) by path, then the next pass of the loop.
Rmdir(p, at) ==
  /\ pc[p] = at
  /\ IF dirId # NoDir /\ owners = {}
       THEN /\ RemoveDir
            /\ attempt' = [attempt EXCEPT ![p] = @ + 1]
            /\ Goto(p, "mkdir")
       ELSE /\ Goto(p, "failed")
            /\ UNCHANGED <<fs, attempt>>
  /\ UNCHANGED <<seen, re, snap, mine, touched, crashes>>

\* Line 784: readLockOwnerFile(ownerPath).
ReadOwner(p) ==
  /\ pc[p] = "readOwner"
  /\ Goto(p, IF Target(p) \in owners THEN "probe" ELSE "failed")
  /\ UNCHANGED <<fs, local, crashes>>

\* Line 791: isLockOwnerDead, modeled as a sound oracle.
Probe(p) ==
  /\ pc[p] = "probe"
  /\ Goto(p, IF pc[Target(p)] = "crashed" THEN "unlinkDead" ELSE "failed")
  /\ UNCHANGED <<fs, local, crashes>>

\* Line 799: unlink(ownerPath) of the dead owner.  The unique file name makes
\* this the arbiter between competing takeovers.
UnlinkDead(p) ==
  /\ pc[p] = "unlinkDead"
  /\ IF Target(p) \in owners
       THEN /\ owners' = owners \ {Target(p)}
            /\ dirVer' = dirVer + 1
            /\ touched' = [touched EXCEPT ![p] = dirId]
            /\ Goto(p, "rmdirDead")
            /\ UNCHANGED <<dirId, nextId>>
       ELSE /\ Goto(p, "failed")
            /\ UNCHANGED <<fs, touched>>
  /\ UNCHANGED <<attempt, seen, re, snap, mine, crashes>>

\* Line 803: directoryIdentity = verifyPrivatePath(lock), after mkdir.
Verify(p) ==
  /\ pc[p] = "verify"
  /\ IF dirId = NoDir
       THEN /\ Goto(p, "failed")
            /\ UNCHANGED mine
       ELSE /\ mine' = [mine EXCEPT ![p] = dirId]
            /\ Goto(p, "writeOwner")
  /\ UNCHANGED <<fs, attempt, seen, re, snap, touched, crashes>>

\* Line 806: writePrivateFile(ownerPath, flag wx), by path.
WriteOwner(p) ==
  /\ pc[p] = "writeOwner"
  /\ IF dirId = NoDir
       THEN /\ Goto(p, "cleanup")
            /\ UNCHANGED fs
       ELSE /\ owners' = owners \cup {p}
            /\ dirVer' = dirVer + 1
            /\ Goto(p, IF PostWriteCheck THEN "postCheck" ELSE "held")
            /\ UNCHANGED <<dirId, nextId>>
  /\ UNCHANGED <<local, crashes>>

\* Line 812: rmdir(lock).catch(() => {}) after a failed owner write.
Cleanup(p) ==
  /\ pc[p] = "cleanup"
  /\ IF dirId # NoDir /\ owners = {} THEN RemoveDir ELSE UNCHANGED fs
  /\ Goto(p, "failed")
  /\ UNCHANGED <<local, crashes>>

\* Lines 820-830: after the write, stat and readdir the lock again.
PostCheck(p) ==
  /\ pc[p] = "postCheck"
  /\ Goto(p, IF dirId = mine[p] /\ owners = {p} THEN "held" ELSE "backoff")
  /\ UNCHANGED <<fs, local, crashes>>

\* Lines 831-834: remove only our own owner file, never the directory.
Backoff(p) ==
  /\ pc[p] = "backoff"
  /\ owners' = owners \ {p}
  /\ dirVer' = dirVer + 1
  /\ Goto(p, "failed")
  /\ UNCHANGED <<dirId, nextId, local, crashes>>

\* The caller finishes its critical section and calls the release function.
Release(p) ==
  /\ pc[p] = "held"
  /\ Goto(p, "relCheck")
  /\ UNCHANGED <<fs, local, crashes>>

\* Lines 841-852: identity and sole-owner checks before releasing.
RelCheck(p) ==
  /\ pc[p] = "relCheck"
  /\ Goto(p, IF dirId = mine[p] /\ owners = {p} THEN "relUnlink" ELSE "wedged")
  /\ UNCHANGED <<fs, local, crashes>>

\* Line 853: unlink(ownerPath).
RelUnlink(p) ==
  /\ pc[p] = "relUnlink"
  /\ owners' = owners \ {p}
  /\ dirVer' = dirVer + 1
  /\ touched' = [touched EXCEPT ![p] = dirId]
  /\ Goto(p, "relRmdir")
  /\ UNCHANGED <<dirId, nextId, attempt, seen, re, snap, mine, crashes>>

\* Line 854: rmdir(lock), by path.
RelRmdir(p) ==
  /\ pc[p] = "relRmdir"
  /\ IF dirId # NoDir /\ owners = {}
       THEN /\ RemoveDir
            /\ Goto(p, "released")
       ELSE /\ Goto(p, "failed")
            /\ UNCHANGED fs
  /\ UNCHANGED <<local, crashes>>

\* A process may die between any two calls.  Its files stay behind.
Crash(p) ==
  /\ pc[p] \notin {"idle", "failed", "released", "crashed"}
  /\ crashes < MaxCrashes
  /\ crashes' = crashes + 1
  /\ Goto(p, "crashed")
  /\ UNCHANGED <<fs, local>>

Next ==
  \E p \in Procs :
    \/ Start(p) \/ Mkdir(p) \/ Stat1(p) \/ Readdir1(p) \/ Grace(p)
    \/ Stat2(p) \/ Readdir2(p) \/ Rmdir(p, "rmdirEmpty") \/ ReadOwner(p)
    \/ Probe(p) \/ UnlinkDead(p) \/ Rmdir(p, "rmdirDead") \/ Verify(p)
    \/ WriteOwner(p) \/ Cleanup(p) \/ PostCheck(p) \/ Backoff(p)
    \/ Release(p) \/ RelCheck(p) \/ RelUnlink(p) \/ RelRmdir(p) \/ Crash(p)

Spec == Init /\ [][Next]_vars

-------------------------------------------------------------------------------
Labels == {"idle", "mkdir", "stat1", "readdir1", "grace", "stat2", "readdir2",
           "rmdirEmpty", "readOwner", "probe", "unlinkDead", "rmdirDead",
           "verify", "writeOwner", "cleanup", "postCheck", "backoff", "held",
           "relCheck", "relUnlink", "relRmdir"} \cup Terminal

TypeOK ==
  /\ dirId \in 0..nextId
  /\ dirVer \in Nat
  /\ owners \subseteq Procs
  /\ dirId = NoDir => owners = {}
  /\ nextId \in Nat
  /\ crashes \in 0..MaxCrashes
  /\ pc \in [Procs -> Labels]
  /\ attempt \in [Procs -> 0..3]
  /\ snap \in [Procs -> SUBSET Procs]
  /\ mine \in [Procs -> 0..nextId]
  /\ touched \in [Procs -> 0..nextId]

\* The property the lock exists for: at most one process is in its critical
\* section.
MutualExclusion == Cardinality({p \in Procs : pc[p] = "held"}) <= 1

\* A holder's recorded directory is the one at the path, and it is the sole
\* owner there.  The release check at lines 841-852 assumes this.
HolderIsRecorded ==
  \A p \in Procs : pc[p] = "held" => dirId = mine[p] /\ owners = {p}

\* Weaker form that holds with the post-write check, where a late writer's
\* owner file can sit beside the holder's until that writer backs off.
HolderOwnsDir ==
  \A p \in Procs : pc[p] = "held" => dirId = mine[p] /\ p \in owners

\* Two owner files in one directory can never be resolved by the code: every
\* later acquisition fails with "ownership cannot be verified".
SingleOwnerFile == Cardinality(owners) <= 1

\* A release never ends in "ownership changed; preserved the lock".
NeverWedged == \A p \in Procs : pc[p] # "wedged"

Perms == Permutations(Procs)
===============================================================================
