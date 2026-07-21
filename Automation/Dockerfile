FROM mcr.microsoft.com/playwright:v1.49.1-jammy

# Set the working directory
WORKDIR /app

# Install Google Chrome Stable
RUN apt-get update && apt-get install -y wget gnupg \
    && wget -q -O - https://dl-ssl.google.com/linux/linux_signing_key.pub | apt-key add - \
    && sh -c 'echo "deb [arch=amd64] http://dl.google.com/linux/chrome/deb/ stable main" >> /etc/apt/sources.list.d/google.list' \
    && apt-get update \
    && apt-get install -y google-chrome-stable \
    && rm -rf /var/lib/apt/lists/*

# Copy package.json and install dependencies
COPY package.json package-lock.json* ./
RUN npm ci

# Copy the rest of the application code
COPY . .

# Set environment variables for Puppeteer/Playwright headless mode
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# Start the consumer service.
# Exec `node` directly (NOT `npm start`) so this process is the container's
# main process and receives SIGTERM from `docker stop`. Through npm, SIGTERM is
# not forwarded to node, so the graceful-shutdown / batch-drain handler never
# runs. Pair with `init: true` in compose (tini as PID 1) to forward signals
# and reap Chrome subprocess zombies.
CMD ["node", "src/sqs-consumer-service.js"]
