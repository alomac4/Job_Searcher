import { discoverLive, discoverSynthetic } from '../../../packages/source-adapters/src/index.js';
import type { TransportHooks } from '../../../packages/source-adapters/src/transport.js';
import { Store, type FailurePoint } from '../../../packages/storage/src/index.js';
import type { Outbox } from '../../../packages/domain/src/index.js';
import { InventoryService } from '../../../packages/research/src/inventory.js';
import { InventoryReports } from '../../../packages/research/src/inventory-reports.js';

export interface WorkerOptions {
  clock?: () => string;
  failurePoint?: FailurePoint;
  deliver?: (item: Outbox) => Promise<void>;
  transport?: TransportHooks;
  ownerToken?: string;
  inventoryDeliveryDirectory?: string;
}
export class MonitoringWorker {
  private busy = false;
  private readonly clock: () => string;
  private readonly inventory: InventoryService;
  private readonly inventoryReports: InventoryReports;
  constructor(readonly store: Store, private readonly options: WorkerOptions = {}) {
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.inventory = new InventoryService(store, this.clock, options.ownerToken);
    this.inventoryReports = new InventoryReports(store, this.clock);
  }
  async tick(): Promise<{ processed: number; processingFailed: boolean; deliveryFailed: boolean }> {
    if (this.busy) return { processed: 0, processingFailed: false, deliveryFailed: false };
    this.busy = true;
    try {
      await this.inventory.tick(this.options.transport);
      // A file-system failure must not starve other profiles, scheduled work or
      // the independent outbox. InventoryReports persists its own retry state.
      let deliveryFailed = false;
      try { await this.inventoryReports.deliver(this.options.inventoryDeliveryDirectory); }
      catch { deliveryFailed = true; }
      await this.store.scheduleDue(this.clock());
      const run = await this.store.claim(this.clock());
      let processingFailed = false;
      if (run) {
        try {
          if (run.fixture.kind === 'employer-direct-live') {
            const fixture = await discoverLive(run.profile, { ...this.options.transport, beforeRequest: async () => {
              await this.store.assertRunLease(run, this.clock()); await this.options.transport?.beforeRequest?.();
            } }, progress => this.store.saveProgress(run, progress, this.clock()), await this.store.discoveryCheckpoints(run.profile));
            await this.store.saveDiscovery(run, fixture, this.clock());
          } else discoverSynthetic(run.profile, run.fixture);
          await this.store.commit(run, this.clock(), this.options.failurePoint);
        } catch {
          processingFailed = true;
          await this.store.fail(run, this.clock());
        }
      }
      const delivery = await this.store.claimDelivery(this.clock());
      if (delivery) {
        try {
          if (this.options.deliver) await this.options.deliver(delivery);
          else await this.store.recordDelivery(delivery, this.clock());
          await this.store.finishDelivery(delivery, this.clock(), true);
        } catch {
          deliveryFailed = true;
          await this.store.finishDelivery(delivery, this.clock(), false);
        }
      }
      return { processed: run ? 1 : 0, processingFailed, deliveryFailed };
    } finally { this.busy = false; }
  }
}