"use client";

import { useEffect, useState } from "react";

import { fetchReleased, slotLabel, updatesByDay, type Roadmap } from "@/lib/roadmap";

/**
 * The /roadmap timeline. The static HTML (and a visitor without JS) shows every update with its slot and no
 * "Released" badge. In the browser the public CHANGELOG.md is fetched once; an update gets the badge only when that
 * file lists it. A failed fetch leaves the page exactly as the static HTML: no badge on anything.
 */
export const RoadmapTimeline = ({ data }: { data: Roadmap }) => {
  const [released, setReleased] = useState<Set<number> | null>(null);

  useEffect(() => {
    let on = true;
    fetchReleased(data.updates.length).then((set) => {
      if (on) setReleased(set);
    });
    return () => {
      on = false;
    };
  }, [data.updates.length]);

  const days = updatesByDay(data.updates);
  const total = data.updates.length;

  return (
    <div className="flex flex-col" data-roadmap-state={released ? "checked" : "unchecked"}>
      <p data-service-note className="pb-8 text-body-m text-muted">{data.serviceNote}</p>
      {days.map((updates, d) => (
        <section key={d} className="border-t dashes-x dash-line-dashed pt-8 pb-10 to-phone:pb-6" aria-labelledby={`day-${d + 1}`}>
          <p className="text-body-s text-muted">{`${slotLabel(updates[0].hours)} to ${slotLabel(updates[updates.length - 1].hours)}`}</p>
          <h2 id={`day-${d + 1}`} className="pt-3 text-h3 text-ink to-laptop:text-h3-md">{`Day ${d + 1}`}</h2>
          <ol className="flex flex-col gap-6 pt-6">
            {updates.map((u) => {
              const isReleased = released?.has(u.n) ?? false;
              return (
                <li key={u.n} data-update={u.n} className="flex gap-4 to-phone:flex-col to-phone:gap-1">
                  <p className="w-34 shrink-0 text-body-s text-muted to-phone:w-auto">{`Update ${u.n} of ${total}`}</p>
                  <div className="min-w-0">
                    <p className="text-body-m text-ink">
                      <span className="text-muted">{`${u.area}: `}</span>
                      {u.title}
                    </p>
                    <p className="pt-1 text-body-s text-muted">{u.line}</p>
                    <p className="pt-2 text-body-s">
                      {isReleased ? (
                        <span data-badge="released" className="rounded-full bg-ink px-3 py-1 text-page">Released</span>
                      ) : (
                        <span className="text-muted">{released ? `Scheduled: ${slotLabel(u.hours)}` : slotLabel(u.hours)}</span>
                      )}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}

      <section className="border-t dashes-x dash-line-dashed pt-8 pb-10" aria-labelledby="after">
        <p className="text-body-s text-muted">Waits for a price source and the 48 h timelock</p>
        <h2 id="after" className="pt-3 text-h3 text-ink to-laptop:text-h3-md">After the schedule</h2>
        <ul className="flex flex-col gap-6 pt-6">
          {data.later.map((l) => (
            <li key={l.title}>
              <p className="text-body-m text-ink">{l.title}</p>
              <p className="pt-1 text-body-s text-muted">{l.line}</p>
              <p className="pt-2 text-body-s text-muted">{l.timing}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="border-t dashes-x dash-line-dashed pt-8 pb-10" aria-labelledby="fixes">
        <h2 id="fixes" className="text-title-l text-ink to-laptop:text-title-l-md">Bonus updates and fixes</h2>
        <p className="pt-3 text-body-m text-muted">None yet. Anything outside this schedule is listed in the changelog when it ships.</p>
      </section>

      <section className="border-t dashes-x dash-line-dashed pt-8" aria-labelledby="soon">
        <h2 id="soon" className="text-title-l text-ink to-laptop:text-title-l-md">Coming soon</h2>
        <p className="pt-3 text-body-m text-muted">More is added here once it is planned.</p>
      </section>
    </div>
  );
};
