export const imageNavigationDelay = 120;

interface PreviewOptions {
  delay?: number;
  thumbnail?: string;
  /** A card flip may already have decoded the full-size image before its white flash. */
  prepared?: HTMLImageElement;
}

interface PendingPreview {
  timer?: ReturnType<typeof setTimeout>;
  resource?: HTMLImageElement;
  finish: (shown: boolean) => void;
}

/** One pending image per viewer. Keep the current frame until the latest request is decoded. */
export function createImagePreview(image: HTMLImageElement, status: HTMLElement) {
  let pending: PendingPreview | undefined;
  let disposed = false;

  const cancel = () => {
    const previous = pending;
    pending = undefined;
    if (previous) {
      clearTimeout(previous.timer);
      previous.resource?.removeAttribute('src');
      previous.finish(false);
    }
    image.removeAttribute('aria-busy');
    status.textContent = '';
  };

  const show = (src: string, alt: string, options: PreviewOptions = {}): Promise<boolean> => {
    cancel();
    if (disposed || !src) return Promise.resolve(false);
    const url = new URL(src, document.baseURI).href;
    if (image.src === url && image.complete && image.naturalWidth > 0) {
      image.alt = alt;
      return Promise.resolve(true);
    }
    image.setAttribute('aria-busy', 'true');
    status.textContent = '正在加载图片…';
    return new Promise((resolve) => {
      const request: PendingPreview = { finish: resolve };
      pending = request;
      const load = async () => {
        try {
          if (options.thumbnail) {
            image.src = options.thumbnail;
            image.alt = alt;
          }
          const next = options.prepared ?? new Image();
          if (!options.prepared) {
            request.resource = next;
            next.decoding = 'async';
            next.src = url;
            await next.decode();
          }
          if (disposed || pending !== request) return;
          image.src = url;
          image.alt = alt;
          pending = undefined;
          image.removeAttribute('aria-busy');
          status.textContent = '';
          resolve(true);
        } catch {
          if (disposed || pending !== request) return;
          pending = undefined;
          image.removeAttribute('aria-busy');
          status.textContent = '图片加载失败，请重新打开或切换图片重试。';
          resolve(false);
        }
      };
      if (options.delay) request.timer = setTimeout(() => void load(), options.delay);
      else void load();
    });
  };

  return {
    show,
    cancel,
    destroy() {
      disposed = true;
      cancel();
    },
  };
}
