FROM ruby:3.2-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Install WEBrick (standard gem in Ruby 3.2+)
RUN gem install webrick

# Install official gemini-api CLI
RUN curl -fsSL https://raw.githubusercontent.com/google-gemini/gemini-api-cli/main/scripts/install.sh | bash \
  && ln -sf /root/.local/bin/gemini-api /usr/local/bin/gemini-api

WORKDIR /app
COPY index.html styles.css app.js server.rb ./

RUN mkdir -p /app/generated

ENV BIND_ADDRESS=0.0.0.0
ENV PORT=8765
EXPOSE 8765

CMD ["ruby", "server.rb"]
