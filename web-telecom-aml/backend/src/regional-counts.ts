// The counter receives only subdivision codes. No request, link or coordinates.
export interface RegionalCount {
  day: string;
  country: string;
  region: string;
  count: number;
}

export class RegionalCounts {
  private readonly pending = new Map<string, RegionalCount>();

  add(country: string, region: string, now = new Date()): boolean {
    if (!/^[A-Z]{2}$/.test(country) || !/^[A-Z0-9]{1,3}$/.test(region)) return false;
    const day = now.toISOString().slice(0, 10);
    const key = day + "/" + country + "/" + region;
    const row = this.pending.get(key);
    if (row) row.count++;
    else if (this.pending.size < 10000) this.pending.set(key, { day, country, region, count: 1 });
    else return false;
    return true;
  }

  // Each database increment must itself meet the minimum group size.
  takeBatches(now = new Date()): RegionalCount[] {
    const today = now.toISOString().slice(0, 10);
    const batches: RegionalCount[] = [];
    for (const [key, row] of this.pending) {
      if (row.count >= 10) batches.push(row);
      else if (row.day === today) continue;
      this.pending.delete(key);
    }
    return batches;
  }
}
