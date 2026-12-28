import { useEffect, useRef, useState } from "react";

/** Keep comparison columns readable at the current content zoom. */
export function useNarrowPane() {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (!el.clientWidth) return; // Hidden behind another tab or workspace: keep the layout it had.
      const style = getComputedStyle(el);
      const unit = parseFloat(style.getPropertyValue("--space-64"));
      const zoom = parseFloat(style.getPropertyValue("--content-zoom")) || 1;
      setNarrow(el.clientWidth < unit * 10 * zoom);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const settings = new MutationObserver(measure);
    settings.observe(document.documentElement, { attributes: true });
    measure();
    return () => { observer.disconnect(); settings.disconnect(); };
  }, []);
  return { ref, narrow };
}
