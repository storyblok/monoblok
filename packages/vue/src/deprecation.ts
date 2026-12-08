const warned = new Set<string>();

/** Logs `message` the first time it is passed. */
export const warnDeprecated = (message: string): void => {
  if (warned.has(message)) {
    return;
  }
  warned.add(message);
  console.warn(`[@storyblok/vue] ${message}`);
};
