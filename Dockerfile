FROM node:20-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js ./
COPY public ./public
RUN mkdir -p data && adduser -D -u 1000 appuser && chown -R appuser:appuser /app
USER appuser
ENV PORT=7860
EXPOSE 7860
CMD ["node", "server.js"]
