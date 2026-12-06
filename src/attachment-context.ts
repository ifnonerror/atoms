export type SourceLocation = {
  part: string;
  page?: number;
  slideId?: string;
  paragraph?: number;
  table?: number;
};
export type AttachmentPart = {
  type: "text" | "table" | "notes" | "image";
  text?: string;
  rows?: string[][];
  imageIndex?: number;
  source: SourceLocation;
};
export type EmbeddedImage = {
  mime: "image/png";
  contentHash: string;
  width: number;
  height: number;
  source: SourceLocation;
  /** Worker transport only; removed before writing normalized metadata. */
  base64?: string;
  objectKey?: string;
};

export type TemplateDescriptor = {
  theme: {
    name: string;
    background: string;
    foreground: string;
    accent: string;
    headingFont?: string;
    bodyFont?: string;
  };
  layouts: {
    name: string;
    placeholders: {
      type: string;
      x: number;
      y: number;
      w: number;
      h: number;
    }[];
  }[];
};
