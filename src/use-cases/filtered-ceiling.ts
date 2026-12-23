// Graph answers a delta filtered by day with 5,000 messages at most, and does not say when it has
// left some out. A cursor taken under a day is followed only while it has returned fewer than this:
// past it, the folder is read whole, and the cursor that closes that read reaches everything.
export const FILTERED_CEILING = 4000;
