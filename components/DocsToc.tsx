"use client";

import { useEffect, useState } from "react";

export type DocsTocGroup = { group: string; items: { id: string; title: string }[] };

/**
 * Documentation menu: shows the chapter names, opens only the chapter being read,
 * and highlights the current section while scrolling.
 */
export function DocsToc({ groups }: { groups: DocsTocGroup[] }) {
  const [active, setActive] = useState(groups[0]?.items[0]?.id ?? "");

  useEffect(() => {
    const ids = groups.flatMap((group) => group.items.map((item) => item.id));
    const sections = ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => Boolean(el));
    const onScroll = () => {
      // The current section is the last one whose top has passed 140px from the top of the window.
      let current = sections[0]?.id ?? "";
      for (const section of sections) {
        if (section.getBoundingClientRect().top <= 140) current = section.id;
      }
      setActive(current);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [groups]);

  const openGroup = groups.find((group) => group.items.some((item) => item.id === active))?.group ?? groups[0]?.group;

  return (
    <nav aria-label="Documentation" className="text-[14px]">
      <p className="mb-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-faint">On this page</p>
      <ul className="space-y-1">
        {groups.map((group) => {
          const open = group.group === openGroup;
          return (
            <li key={group.group}>
              <a
                href={`#${group.items[0].id}`}
                className={`block rounded-lg px-3 py-2 font-semibold transition-colors ${
                  open ? "bg-doc-card text-ink" : "text-nav hover:bg-doc-card hover:text-ink"
                }`}
              >
                {group.group}
              </a>
              {open ? (
                <ul className="mb-2 ml-3 mt-1 border-l border-doc-card-line">
                  {group.items.map((item) => {
                    const current = item.id === active;
                    return (
                      <li key={item.id}>
                        <a
                          href={`#${item.id}`}
                          aria-current={current ? "location" : undefined}
                          className={`-ml-px block border-l-2 py-1.5 pl-4 pr-2 leading-snug transition-colors ${
                            current ? "border-blue font-semibold text-blue" : "border-transparent text-body hover:text-ink"
                          }`}
                        >
                          {item.title}
                        </a>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
