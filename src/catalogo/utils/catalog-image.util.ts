interface ImageOptions {
  width?: number;
}

export function getCatalogImageUrl(
  url?: string | null,
  options: ImageOptions = {},
): string | null {
  if (!url) return null;

  const { width = 1200 } = options;

  // GOOGLE DRIVE
  if (url.includes('drive.google.com')) {
    const match = url.match(/\/d\/([^/]+)/);

    if (match?.[1]) {
      return `https://drive.google.com/thumbnail?id=${match[1]}&sz=w${width}`;
    }
  }

  // CLOUDINARY
  if (url.includes('res.cloudinary.com')) {
    return url.replace(
      '/upload/',
      `/upload/w_${width},c_limit,f_jpg,q_auto/`,
    );
  }

  return url;
}