Lab.register({
  id: 'undoredo', nav: 'Undo and redo logs', cat: 'Database', mode: 'step',
  title: 'Why does the data survive even if the power goes out right after a commit?',
  why: 'If changes were written straight to the data files, every commit would have to modify several places on disk, which is slow, and if the server went down in the middle of writing, there would be no way to know how far the changes had been applied. The undo log and redo log record the value before the change and the content of the change separately, so that writing to the data files can be postponed, while after a failure, committed changes can be filled in again and uncommitted changes can be rolled back.',
  use: 'In MySQL InnoDB, rollback and the reading of earlier versions in MVCC use the undo log, and recovery after the server goes down uses both logs, and developers do not need to record either of them separately. In operation you meet them in settings such as innodb_flush_log_at_trx_commit, which decide whether the redo log is reliably written to disk at every commit. A value other than 1 makes writes faster, but some recent commits can be lost in a failure.',
  intro: 'When a database changes data, it does not modify the data file right away. It changes the data in memory first and leaves two records: one needed to undo the change (undo) and one needed to apply it again (redo).',
  terms: ['Undo log and redo log', 'ACID', 'MVCC (multiversion concurrency control)', 'Transaction'], ranks: ['dbengine', 'isolation'],
  controls: [
    { id: 'what', label: 'What happens', type: 'select', value: 'crashAfter', options: [['commit', 'A normal commit'], ['rollback', 'A rollback without committing'], ['crashAfter', 'The server goes down right after the commit (before the write to the data file)'], ['crashBefore', 'The server goes down before the commit']] },
  ],
  presets: [
    { t: 'Default settings', q: 'If the server goes down right after the commit, before the write to the data file, what is the value after a restart?', d: 'A failure right after the commit. The data file holds the old value, but after a restart the value is the new one.', v: { what: 'crashAfter' } },
    { t: 'A failure before the commit', q: 'What if the server goes down before the commit?', d: 'After a restart, the change is as if it never happened.', v: { what: 'crashBefore' } },
    { t: 'Rollback', q: 'What if you roll back without committing?', d: 'The data is returned to the earlier value that was kept in the undo log.', v: { what: 'rollback' } },
    { t: 'A normal commit', q: 'What if it is a normal commit?', d: 'At commit time, only the log is written to disk.', v: { what: 'commit' } },
  ],
  code: function (c) {
    return 'START TRANSACTION;\nUPDATE account SET balance = 500 WHERE id = 1;   -- it was 1000\n' + (c.what === 'rollback' ? 'ROLLBACK;' : c.what === 'crashBefore' ? '-- (the server goes down here)' : 'COMMIT;' + (c.what === 'crashAfter' ? '\n-- (the server goes down right after the commit reply)' : ''));
  },
  label: function (c) { return { commit: 'A normal commit', rollback: 'Rollback', crashAfter: 'Failure right after the commit', crashBefore: 'Failure before the commit' }[c.what]; },
  columns: ['Final balance', 'Used to undo', 'Used to reapply', 'Property guaranteed'],
  simulate: function (c) {
    var ev = [], sum = [], S = { mem: '1000', logbuf: '(empty)', file: '1000', redo: '(empty)', undo: '(empty)', tx: 'Not started', flow: '' }, W = c.what, fin, usedU = 'Not used', usedR = 'Not used', prop;
    // flow: the copying that happens at that step (commit: log buffer → redo log on disk, replay: redo log → memory). It is shown as an arrow only at that step
    function push(s, k) { ev.push({ s: s, k: k, snap: JSON.parse(JSON.stringify(S)) }); S.flow = ''; }
    push('The balance of account 1 is 1000. This value is in the data file on disk, and the same value is also loaded in memory (the buffer pool).', '');
    S.tx = 'In progress'; S.undo = 'Earlier value of account 1 = 1000'; push('The UPDATE starts. First, the value before the change, 1000, is recorded in the undo log. It is used when the change has to be undone, and when another transaction has to read the value from before the change, an earlier version (MVCC).', '');
    S.mem = '500 (not written to disk yet)'; push('The data held in memory is changed to 500. The data file on disk is still 1000. Changing the data file right away every time would require writes to many places on the disk, which is slow, so the changes are written later in a batch.', '');
    S.logbuf = '"Account 1 = 500"'; push('What was changed, and how, is recorded as redo log. It is first written to the log buffer in memory. It is written to the redo log file on disk at commit at the latest, and background threads can also write the contents of the log buffer to disk before that. A log only needs to be appended to the end of a file, so this is much faster than changing the data file.', '');
    if (W === 'rollback') {
      S.mem = '1000'; S.tx = 'Rolled back'; S.undo = '(to be cleaned up after use)'; usedU = 'Undo log'; fin = '1000'; prop = 'Atomicity';
      push('ROLLBACK: The data in memory is returned to the earlier value, 1000, which was kept in the undo log. Everything the transaction did is canceled.', 'good');
      sum.push('A rollback is done with the undo log. The undo log supports "all applied or all canceled" (atomicity).');
    } else if (W === 'crashBefore') {
      S.redo = '"Account 1 = 500" (maybe partly on disk, no committed note)'; S.mem = '(lost)'; S.logbuf = '(lost)'; S.tx = 'Stopped before commit (server down)'; push('The server went down before the commit. Everything in memory is lost. What remains on disk is the data file (1000) and the log that had been written to disk.', 'bad');
      S.mem = '(restarting)'; S.logbuf = '(empty)'; S.tx = 'Not committed (found by recovery)'; push('The server starts again. Recovery reads the redo log, applies again the changes that remain on disk, and then finds the transactions that have no record that they committed.', '');
      S.mem = '1000'; S.tx = 'Rolled back (during recovery)'; usedU = 'Undo log'; usedR = 'Redo log (at the start of recovery)'; fin = '1000'; prop = 'Atomicity';
      push('The changes of the transaction that was not committed are undone using the undo log. The balance is 1000. The user never received a "commit succeeded" reply, so this result is correct.', 'good');
      sum.push('Changes that were not committed do not remain after a failure. Recovery undoes them with the undo log.');
      sum.push('This screen shows the case where the server stops right after the UPDATE. After more time passes, an uncommitted change is sometimes written to the data file first. Even if the server stops then, the result is the same, because recovery restores that page to the previous value in the undo log.');
    } else {
      S.redo = '"Account 1 = 500" + committed note (on disk)'; S.logbuf = '(written to disk)'; S.tx = 'Committed'; S.flow = 'commit';
      push('COMMIT: The redo log is written to disk for certain (fsync). Only after this is done does the server reply "commit succeeded" to the user. Even at this point the data file is still 1000. What is written to disk at commit time is only the log.', 'good');
      if (W === 'commit') {
        S.file = '500'; S.mem = '500'; usedR = 'Not used (no failure occurred)'; fin = '500'; prop = 'Durability';
        push('A while later, a background task writes the changed data in memory to the data file (flushing). Now the data file also holds 500. After that, the corresponding redo log is no longer needed.', '');
        sum.push('The speed of a commit is set by the speed of writing the log to disk. Reflecting the changes in the data file is done later, in batches.');
      } else {
        S.mem = '(lost)'; S.logbuf = '(lost)'; push('The server went down right after the commit reply, before the changes were written to the data file. The 500 in memory is lost, and the data file still holds 1000. The user has already received "success".', 'bad');
        S.mem = '(restarting)'; S.logbuf = '(empty)'; push('The server starts again. Recovery reads the redo log on disk from the last checkpoint.', '');
        S.mem = '500'; S.file = '500'; S.flow = 'replay'; usedR = 'Redo log'; fin = '500'; prop = 'Durability';
        push('The redo log has "account 1 set to 500" and the record that it committed. This change is applied again. The balance is recovered as 500. No committed data was lost.', 'good');
        sum.push('A committed change is recovered from the redo log even if it was not yet written to the data file. The redo log supports "what is committed remains even after a failure" (durability).');
      }
    }
    sum.push('Writing the log to disk before the data in this way is called write-ahead logging (WAL). Undo is in charge of "rolling back" and "showing earlier versions", and redo is in charge of "reapplying".');
    return { events: ev, summary: sum, row: [fin, usedU, usedR, prop] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : null;
    if (!s) { H.text(v, 'Press Run to start.'); return; }
    H.table(v, ['Location', 'Content'], [
      { cells: ['Memory (buffer pool)', { v: s.mem, cls: s.mem.indexOf('500') === 0 ? 'hot' : s.mem.indexOf('lost') >= 0 ? 'bad' : '' }] },
      { cells: ['Memory: redo log buffer', { v: s.logbuf, cls: s.logbuf.indexOf('lost') >= 0 ? 'bad' : '' }] },
      { cells: ['Disk: data file', { v: s.file, cls: s.file === '500' ? 'good' : '' }] },
      { cells: ['Disk: redo log', { v: s.redo, cls: s.redo.indexOf('committed note (') >= 0 ? 'good' : '' }] },
      { cells: ['Undo log', s.undo] },
    ], 'Where the balance of account 1 is stored');
  },
  // Diagram: The top is memory, which is lost when the server goes down, and the bottom is the disk, which stays. How far the change has been recorded decides the difference between a commit and recovery.
  draw: function (P, sim, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { mem: '1000', logbuf: '(empty)', file: '1000', redo: '(empty)', undo: '(empty)', tx: 'Not started', flow: '' }, gone = s.mem.indexOf('lost') >= 0, redoOk = s.redo.indexOf('committed note (') >= 0;
    P.size(680, 322);
    P.box('tx', 16, 16, 648, 36, { cls: s.tx === 'Committed' ? 'good' : /Rolled back|Stopped|Not committed/.test(s.tx) ? 'bad' : 'plain', title: 'Transaction state', right: s.tx });
    P.region('ram', 16, 66, 648, 84, 'Memory: lost when the server goes down');
    P.box('mem', 28, 98, 300, 42, { cls: gone ? 'bad' : s.mem.indexOf('500') === 0 ? 'hot' : 'plain', title: 'Balance loaded in the buffer pool', sub: s.mem });
    P.box('logbuf', 340, 98, 312, 42, { cls: s.logbuf.indexOf('lost') >= 0 ? 'bad' : s.logbuf.indexOf('"') === 0 ? 'hot' : 'plain', title: 'Redo log buffer', sub: s.logbuf });
    P.region('disk', 16, 164, 648, 142, 'Log and data files (what is written to disk is kept even when the server goes down)');
    P.box('redo', 28, 198, 624, 30, { cls: redoOk ? 'good' : 'plain', title: 'Redo log', right: s.redo });
    P.box('undo', 28, 232, 624, 30, { cls: 'plain', title: 'Undo log', right: s.undo });
    P.box('file', 28, 266, 624, 30, { cls: s.file === '500' ? 'good' : 'plain', title: 'Data file', right: s.file });
    if (s.flow === 'commit') P.arrow('wr', 'logbuf:b:0.5', 'redo:t:0.8', { cls: 'good' });
    if (s.flow === 'replay') P.arrow('rp', 'redo:t:0.2', 'mem:b:0.4', { cls: 'good' });
    P.note('A commit does not mean "written to the data file". It means "recorded in the redo log". Even if the value in memory is lost, it can be rebuilt as long as the redo log remains, and changes that were not committed are undone with the earlier values in the undo log.');
  },
  assume: 'This is a simplified version of the structure of MySQL InnoDB. Details are left out, such as the fact that changes to the undo log are themselves protected by the redo log, and the several stages of writing to disk (such as the operating system cache and the doublewrite buffer). I ran the four cases on MySQL 8.4.11 (a dedicated container with the default settings: innodb_flush_log_at_trx_commit=1 and the binary log enabled) and compared the results. "The server stops" means that the mysqld process was forcibly terminated (SIGKILL), not that the power was cut. So I could not directly confirm what fsync protects in a power failure, where even the contents that were only in the operating system cache are lost; I confirmed only that an fsync of the redo log happens at commit and that right after the commit response the amount of redo log not yet written to disk is 0 bytes. To see what is in the data file, I copied out the file of the account table (account.ibd) and read the 4 bytes that store the balance. When the server was terminated right after the commit response, the data file had 1000, the error log of the restarted server recorded that the redo log was read from the checkpoint and applied again (with 0 transactions rolled back), and the balance was 500. When it was terminated before the commit, the log recorded that the redo log was applied again and then 1 row of 1 transaction was rolled back, and the balance was 1000. With ROLLBACK, the number of undo log entries went from 1 to 0 and the value returned to 1000. I also confirmed that after the UPDATE and before the commit, another session reads the previous value 1000 (MVCC). With a normal commit, there were 0 writes to the data file and 1 dirty page at the time of the commit, and the data file was written later (over several runs it was often written by itself within 2 seconds, and once it was still not written after 60 seconds, so I forced the write). The runs also showed things that differ from the simple picture on the screen. The redo log of an uncommitted change was also written to disk by background threads soon afterward (between a few milliseconds and 0.2 seconds, depending on the run). An uncommitted change was sometimes written to the data file first (after waiting 0.2 to 0.6 seconds after the UPDATE, the data file had 500). Even when the server was terminated in that state, recovery rolled the change back with the undo log and the balance was 1000. Conversely, in one run the server was terminated right after the commit response, but the data file had already been written with 500 in that interval (about 0.2 seconds); in that case I ran it again until the situation on the screen occurred (the data file still has 1000). The explanation that appending to a log is faster than changing the data file was not confirmed by measuring speed.',
});
