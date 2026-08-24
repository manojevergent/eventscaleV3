"use client";

import { useEffect } from "react";

export function SetTitle({ title }: { title: string }) {
  useEffect(() => {
    if (title) document.title = title + " · EventScale";
  }, [title]);
  return null;
}
