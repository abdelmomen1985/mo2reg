FROM node:24-alpine
WORKDIR /app
COPY package.json registry.mjs registry.config.mjs ./
ENV HOST=0.0.0.0 PORT=8790
EXPOSE 8790
CMD ["node", "registry.mjs"]
