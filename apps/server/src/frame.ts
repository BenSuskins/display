import type { LoadFrameView } from "./application/frameView";
import { fail, succeed, type Result } from "./domain/result";
import { renderFrameHtml, renderFrameIdentityHtml } from "./render/layout";
import type { FrameBytes } from "./render/packMonochrome";
import type { RasterFailure, Rasteriser } from "./render/rasteriser";

export type Frame = {
  readonly bytes: FrameBytes;
  /** Identifies the image so an unchanged Frame can be answered with a 304 and
   * the Device can skip the 12 s refresh guard entirely — see ADR-0002. */
  readonly etag: string;
};

export type FrameRequest = {
  readonly now: Date;
};

export type FrameComposer = {
  readonly compose: (
    request: FrameRequest,
  ) => Promise<Result<Frame, RasterFailure>>;
  readonly previewHtml: (request: FrameRequest) => Promise<string>;
};

export const frameComposer = ({
  loadView,
  rasteriser,
}: {
  readonly loadView: LoadFrameView;
  readonly rasteriser: Pick<Rasteriser, "rasterise">;
}): FrameComposer => ({
  previewHtml: async ({ now }) => renderFrameHtml(await loadView(now)),

  compose: async ({ now }) => {
    const view = await loadView(now);
    const rastered = await rasteriser.rasterise(renderFrameHtml(view));
    if (!rastered.ok) return fail(rastered.failure);

    // The visible footer clock changes every minute; the ETag must not.
    return succeed({
      bytes: rastered.value,
      etag: `"${Bun.hash(renderFrameIdentityHtml(view)).toString(16)}"`,
    });
  },
});
