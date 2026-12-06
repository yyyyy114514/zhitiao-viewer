'use strict';
// Background slow-warmup crawler for pre-archiving collections, monthlies, daily feeds, or IDs into SQLite.
// Strictly serial, skips already-archived docs, enforces daily crawl quota, pause/resume/cancel controllable from Admin.

class CrawlWorker {
  constructor({ store, resolvers }) {
    this.store = store;
    this.resolvers = resolvers; // { resolveJobItems, fetchAndArchiveItem }
    this.paused = false;
    this.running = false;
    this.cancelledIds = new Set();
    this.todayDay = new Date().toISOString().slice(0, 10);
    this.todayCrawled = 0;
  }

  syncDay() {
    const day = new Date().toISOString().slice(0, 10);
    if (this.todayDay !== day) {
      this.todayDay = day;
      this.todayCrawled = 0;
    }
  }

  status() {
    this.syncDay();
    const settings = this.store.getSettings();
    return {
      paused: this.paused,
      running: this.running,
      todayCrawled: this.todayCrawled,
      dailyCrawlLimit: Number(settings.dailyCrawlLimit || 200),
      jobs: this.store.listCrawlJobs(40),
    };
  }

  enqueue({ jobType, targetId, label }) {
    const job = this.store.createCrawlJob({ jobType, targetId, label });
    this.kick();
    return job;
  }

  control(action, jobId) {
    if (action === 'pause') this.paused = true;
    else if (action === 'resume') {
      this.paused = false;
      this.kick();
    } else if (action === 'cancel' && jobId) {
      this.cancelledIds.add(Number(jobId));
      this.store.updateCrawlJob(Number(jobId), { status: 'cancelled' });
    }
    return this.status();
  }

  kick() {
    if (this.running || this.paused) return;
    this.running = true;
    this._loop()
      .catch(() => {})
      .finally(() => {
        this.running = false;
      });
  }

  async _loop() {
    while (!this.paused) {
      this.syncDay();
      const settings = this.store.getSettings();
      const dailyLimit = Number(settings.dailyCrawlLimit || 200);
      if (this.todayCrawled >= dailyLimit) {
        this.paused = true;
        break;
      }

      const nextJob =
        typeof this.store.nextPendingCrawlJob === 'function'
          ? this.store.nextPendingCrawlJob()
          : (this.store.listCrawlJobs(1000) || []).reverse().find((j) => j.status === 'queued' || j.status === 'running');
      if (!nextJob) break;

      if (this.cancelledIds.has(nextJob.id)) {
        this.store.updateCrawlJob(nextJob.id, { status: 'cancelled' });
        continue;
      }

      try {
        this.store.updateCrawlJob(nextJob.id, { status: 'running', error_msg: '' });
        const items = await this.resolvers.resolveJobItems(nextJob.job_type, nextJob.target_id);
        const total = items.length;
        let done = 0;
        let failed = 0;
        this.store.updateCrawlJob(nextJob.id, { total_items: total, done_items: 0, failed_items: 0 });

        for (const item of items) {
          if (this.cancelledIds.has(nextJob.id)) {
            this.store.updateCrawlJob(nextJob.id, { status: 'cancelled', done_items: done, failed_items: failed });
            break;
          }
          if (this.paused) {
            this.store.updateCrawlJob(nextJob.id, { status: 'queued', done_items: done, failed_items: failed });
            return;
          }
          this.syncDay();
          if (this.todayCrawled >= Number(this.store.getSettings().dailyCrawlLimit || 200)) {
            this.paused = true;
            this.store.updateCrawlJob(nextJob.id, { status: 'queued', done_items: done, failed_items: failed, error_msg: '已达今日抓取上限，已自动暂停' });
            return;
          }

          if (this.store.hasArchiveDoc(item.kind, item.id)) {
            done++;
            this.store.updateCrawlJob(nextJob.id, { done_items: done });
            continue;
          }
          try {
            await this.resolvers.fetchAndArchiveItem(item.kind, item.id);
            this.todayCrawled++;
            done++;
            const pauseMs = 750 + Math.floor(Math.random() * 1150) + (this.todayCrawled % 10 === 0 ? 2200 + Math.floor(Math.random() * 1800) : 0);
            await new Promise((r) => setTimeout(r, pauseMs));
          } catch {
            failed++;
          }
          this.store.updateCrawlJob(nextJob.id, { done_items: done, failed_items: failed });
        }

        if (!this.cancelledIds.has(nextJob.id)) {
          if (total > 0 && done === 0 && failed > 0) {
            this.store.updateCrawlJob(nextJob.id, {
              status: 'failed',
              done_items: done,
              failed_items: failed,
              error_msg: `全部 ${failed} 项抓取失败`,
            });
          } else {
            this.store.updateCrawlJob(nextJob.id, { status: 'done', done_items: done, failed_items: failed });
          }
        }
      } catch (e) {
        if (this.cancelledIds.has(nextJob.id)) {
          this.store.updateCrawlJob(nextJob.id, { status: 'cancelled' });
        } else {
          this.store.updateCrawlJob(nextJob.id, { status: 'failed', error_msg: String(e && e.message).slice(0, 300) });
        }
      }
    }
  }
}

module.exports = { CrawlWorker };
