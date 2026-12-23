import { lazyChunk } from "../Common/lazyChunk";

/** The Analytics view, fetched on first use: the Board never pays for it (#2829). The chunk handling is shared (#3374). */
const LazyAnalyticsView = lazyChunk(() => import("./AnalyticsView"), { label: "Analytics" });
export default LazyAnalyticsView;
