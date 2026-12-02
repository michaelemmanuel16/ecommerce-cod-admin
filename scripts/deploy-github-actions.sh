#!/bin/bash

# Automated Deployment Script for GitHub Actions
# This script is executed on the production server by GitHub Actions
# It pulls pre-built Docker images from GHCR and updates the containers

set -e  # Exit on any error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
COMPOSE_FILE="docker-compose.prod.yml"
BACKUP_SCRIPT="./scripts/backup-database.sh"
HEALTH_CHECK_TIMEOUT=30
ROLLBACK_ENABLED=true
BACKEND_IMAGE_REPO="ghcr.io/michaelemmanuel16/ecommerce-cod-admin/backend"
FRONTEND_IMAGE_REPO="ghcr.io/michaelemmanuel16/ecommerce-cod-admin/frontend"

echo -e "${BLUE}╔═══════════════════════════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║   E-Commerce COD Admin - Automated Deployment                ║${NC}"
echo -e "${BLUE}╚═══════════════════════════════════════════════════════════════╝${NC}"
echo ""
echo -e "${GREEN}Deployment started at: $(date)${NC}"
echo ""

# Step 1: Pre-deployment checks
echo -e "${BLUE}[1/7] Running pre-deployment checks...${NC}"

if [ ! -f "$COMPOSE_FILE" ]; then
    echo -e "${RED}Error: $COMPOSE_FILE not found!${NC}"
    exit 1
fi

if docker-compose -p production -f "$COMPOSE_FILE" ps | grep -q "Up"; then
    echo -e "${YELLOW}Warning: Some containers are not running${NC}"
fi

echo -e "${GREEN}✓ Pre-deployment checks passed${NC}"
echo ""

# Step 2: Backup database
echo -e "${BLUE}[2/7] Creating database backup...${NC}"

# A missing, failed or empty backup stops the deploy here, before any image pull
# or migration. The restore point must exist before the database can change.
if [ ! -f "$BACKUP_SCRIPT" ]; then
    echo -e "${RED}Error: backup script not found at $BACKUP_SCRIPT. Stopping the deployment.${NC}"
    exit 1
fi

BACKUP_MARKER=$(mktemp)
BACKUP_DIR_CHECK="${BACKUP_DIR:-$(grep -hE '^BACKUP_DIR=' .env .env.production 2>/dev/null | head -1 | cut -d= -f2-)}"
BACKUP_DIR_CHECK="${BACKUP_DIR_CHECK:-./backups}"

if ! bash "$BACKUP_SCRIPT"; then
    rm -f "$BACKUP_MARKER"
    echo -e "${RED}Error: database backup failed. Stopping the deployment (nothing was pulled or migrated).${NC}"
    exit 1
fi

# Belt and braces: a fresh, non-empty backup file must exist
NEW_BACKUP=$(find "$BACKUP_DIR_CHECK" -maxdepth 1 -name 'postgres_backup_*.sql.gz' -newer "$BACKUP_MARKER" -size +0c 2>/dev/null | sort | tail -1)
rm -f "$BACKUP_MARKER"
if [ -z "$NEW_BACKUP" ] || [ ! -s "$NEW_BACKUP" ]; then
    echo -e "${RED}Error: no new non-empty backup file found in $BACKUP_DIR_CHECK. Stopping the deployment.${NC}"
    exit 1
fi
echo -e "${GREEN}✓ Database backup completed: $NEW_BACKUP${NC}"
echo ""

# Step 3: Store current image tags for rollback
echo -e "${BLUE}[3/7] Storing current state for rollback...${NC}"

CURRENT_BACKEND_IMAGE=$(docker inspect ecommerce-cod-backend --format='{{.Image}}' 2>/dev/null || echo "")
CURRENT_FRONTEND_IMAGE=$(docker inspect ecommerce-cod-frontend --format='{{.Image}}' 2>/dev/null || echo "")

# Compose runs the :main tag, so the rollback copy must be a tag of the same
# repo. Tag the images that run now as :rollback BEFORE the pull moves :main.
[ -n "$CURRENT_BACKEND_IMAGE" ] && docker tag "$CURRENT_BACKEND_IMAGE" "$BACKEND_IMAGE_REPO:rollback" 2>/dev/null || true
[ -n "$CURRENT_FRONTEND_IMAGE" ] && docker tag "$CURRENT_FRONTEND_IMAGE" "$FRONTEND_IMAGE_REPO:rollback" 2>/dev/null || true

# Run the previous images again: point :main back at :rollback, then recreate.
# Usage: rollback_services backend frontend
rollback_services() {
    echo -e "${YELLOW}Rolling back to the images that ran before this deploy...${NC}"
    echo -e "${YELLOW}NOTE: a code rollback does NOT undo database migrations. If this deploy${NC}"
    echo -e "${YELLOW}ran a migration (for example the Decimal money migration), restore the${NC}"
    echo -e "${YELLOW}pre-deploy backup (scripts/database-restore.sh, backup path shown in step 2).${NC}"
    for svc in "$@"; do
        case "$svc" in
            backend)  repo="$BACKEND_IMAGE_REPO" ;;
            frontend) repo="$FRONTEND_IMAGE_REPO" ;;
        esac
        if docker image inspect "$repo:rollback" > /dev/null 2>&1; then
            docker tag "$repo:rollback" "$repo:main"
        else
            echo -e "${RED}No $svc rollback image found. $svc was NOT rolled back.${NC}"
        fi
    done
    docker-compose -p production -f "$COMPOSE_FILE" up -d --no-deps "$@" || true
}

echo -e "${GREEN}✓ Current state saved${NC}"
echo ""

# Step 4: Pull new images from GHCR
echo -e "${BLUE}[4/7] Pulling new Docker images from GHCR...${NC}"

if docker-compose -p production -f "$COMPOSE_FILE" pull backend frontend; then
    echo -e "${GREEN}✓ Images pulled successfully${NC}"
else
    echo -e "${RED}Error: Failed to pull images${NC}"
    exit 1
fi
echo ""

# Step 4.5: Verify frontend image contains production URLs (not staging)
echo -e "${BLUE}[4.5/7] Verifying frontend image configuration...${NC}"
STAGING_CHECK=$(docker run --rm ghcr.io/michaelemmanuel16/ecommerce-cod-admin/frontend:main \
  sh -c 'grep -r "staging.codadminpro.com" /usr/share/nginx/html/assets/*.js' 2>/dev/null || true)

if [ -n "$STAGING_CHECK" ]; then
  echo -e "${RED}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
  echo -e "${RED}ERROR: Frontend image contains staging URLs!${NC}"
  echo -e "${RED}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
  echo -e "${YELLOW}The :main image was built from develop branch or with wrong build args${NC}"
  echo -e "${YELLOW}This usually means:${NC}"
  echo -e "${YELLOW}1. Docker image cache on GitHub Actions used wrong build${NC}"
  echo -e "${YELLOW}2. The :main tag was overwritten by develop build${NC}"
  echo -e "${YELLOW}3. Need to force rebuild with --no-cache${NC}"
  echo -e "${RED}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
  echo -e "${YELLOW}Found staging URLs in bundle:${NC}"
  echo "$STAGING_CHECK"
  echo -e "${RED}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
  exit 1
fi
echo -e "${GREEN}✓ Frontend image configuration verified - no staging URLs found${NC}"
echo ""

# Step 5: Update containers (detect fresh vs rolling deployment)
echo -e "${BLUE}[5/7] Updating containers...${NC}"

# Check if this is a fresh deployment or an update
POSTGRES_EXISTS=$(docker ps -a --filter "name=ecommerce-cod-postgres" --format "{{.Names}}" 2>/dev/null || true)

if [ -z "$POSTGRES_EXISTS" ]; then
    # Fresh deployment - start full stack
    echo -e "${YELLOW}Fresh deployment detected - starting full stack...${NC}"
    
    # Clean up any orphaned containers to prevent name conflicts
    echo -e "${YELLOW}Cleaning up any orphaned containers...${NC}"
    docker ps -aq --filter "name=ecommerce-cod" | xargs -r docker rm -f 2>/dev/null || true
    docker-compose -p production -f "$COMPOSE_FILE" down --remove-orphans 2>/dev/null || true
    
    if docker-compose -p production -f "$COMPOSE_FILE" up -d; then
        echo -e "${GREEN}✓ Full stack started${NC}"
        
        # Wait for services to initialize
        echo -e "${YELLOW}Waiting for services to initialize...${NC}"
        sleep 15
        
        # Run migrations for fresh deployment
        echo -e "${YELLOW}Running database migrations...${NC}"
        if docker-compose -p production -f "$COMPOSE_FILE" exec -T backend npx prisma migrate deploy; then
            echo -e "${GREEN}✓ Migrations completed${NC}"
        else
            echo -e "${RED}Error: prisma migrate deploy failed. Stopping the deployment.${NC}"
            exit 1
        fi
    else
        echo -e "${RED}Error: Failed to start full stack${NC}"
        exit 1
    fi
else
    # Rolling update - only update app containers
    echo -e "${YELLOW}Existing deployment detected - performing rolling update...${NC}"
    
    # Clean up any potential conflicting containers by name
    # This prevents "Conflict. The container name is already in use" errors
    echo -e "${YELLOW}Ensuring no name conflicts for app containers...${NC}"
    docker rm -f ecommerce-cod-backend ecommerce-cod-frontend 2>/dev/null || true
    
    # Update backend first
    echo -e "${YELLOW}Updating backend service...${NC}"
    if docker-compose -p production -f "$COMPOSE_FILE" up -d --no-deps backend; then
        echo -e "${GREEN}✓ Backend container updated${NC}"
        
        # Wait for backend to be healthy
        echo -e "${YELLOW}Waiting for backend to be healthy...${NC}"
        sleep 10
    else
        echo -e "${RED}Error: Failed to update backend${NC}"
        if [ "$ROLLBACK_ENABLED" = true ]; then
            echo -e "${YELLOW}Initiating rollback...${NC}"
            rollback_services backend
        fi
        exit 1
    fi
    
    # Update frontend
    echo -e "${YELLOW}Updating frontend service...${NC}"
    if docker-compose -p production -f "$COMPOSE_FILE" up -d --no-deps frontend; then
        echo -e "${GREEN}✓ Frontend container updated${NC}"
    else
        echo -e "${RED}Error: Failed to update frontend${NC}"
        if [ "$ROLLBACK_ENABLED" = true ]; then
            echo -e "${YELLOW}Initiating rollback...${NC}"
            rollback_services frontend
        fi
        exit 1
    fi

    # Reload nginx to pick up config changes (nginx.conf is bind-mounted).
    # Use SIGHUP for graceful reload — avoids port conflicts from a full restart.
    echo -e "${YELLOW}Reloading nginx configuration...${NC}"
    if docker kill --signal=HUP ecommerce-cod-nginx 2>/dev/null; then
        echo -e "${GREEN}✓ Nginx configuration reloaded${NC}"
    else
        echo -e "${YELLOW}Warning: Nginx reload signal failed${NC}"
    fi
fi

echo ""

# Step 6: Health checks
echo -e "${BLUE}[6/7] Running health checks...${NC}"

# Check backend health using Docker's built-in health status
echo -e "${YELLOW}Checking backend health...${NC}"
BACKEND_HEALTHY=false
for i in {1..12}; do
    HEALTH_STATUS=$(docker inspect --format='{{.State.Health.Status}}' ecommerce-cod-backend 2>/dev/null || echo "unknown")
    if [ "$HEALTH_STATUS" = "healthy" ]; then
        BACKEND_HEALTHY=true
        echo -e "${GREEN}✓ Backend is healthy${NC}"
        break
    fi
    echo -e "${YELLOW}Attempt $i/12: Backend status is '$HEALTH_STATUS', waiting...${NC}"
    sleep 5
done

if [ "$BACKEND_HEALTHY" = false ]; then
    echo -e "${RED}✗ Backend health check failed${NC}"
    # Show container logs for debugging
    echo -e "${YELLOW}Recent backend logs:${NC}"
    docker logs ecommerce-cod-backend --tail 30 2>&1 || true

    if [ "$ROLLBACK_ENABLED" = true ]; then
        echo -e "${YELLOW}Initiating rollback due to failed health checks...${NC}"
        rollback_services backend frontend
        echo -e "${RED}Deployment failed and rolled back${NC}"
        exit 1
    else
        exit 1
    fi
fi

# Check frontend health using Docker's built-in health status
echo -e "${YELLOW}Checking frontend health...${NC}"
FRONTEND_HEALTHY=false
for i in {1..12}; do
    HEALTH_STATUS=$(docker inspect --format='{{.State.Health.Status}}' ecommerce-cod-frontend 2>/dev/null || echo "unknown")
    if [ "$HEALTH_STATUS" = "healthy" ]; then
        FRONTEND_HEALTHY=true
        echo -e "${GREEN}✓ Frontend is healthy${NC}"
        break
    fi
    echo -e "${YELLOW}Attempt $i/12: Frontend status is '$HEALTH_STATUS', waiting...${NC}"
    sleep 10
done

if [ "$FRONTEND_HEALTHY" = false ]; then
    echo -e "${RED}✗ Frontend health check failed${NC}"

    # Show frontend container logs for debugging
    echo -e "${YELLOW}Recent frontend logs:${NC}"
    docker logs ecommerce-cod-frontend --tail 50 2>&1 || true

    # Also show nginx reverse proxy logs
    echo -e "${YELLOW}Recent nginx (reverse proxy) logs:${NC}"
    docker logs ecommerce-cod-nginx --tail 30 2>&1 || true

    # Check if nginx is actually running in frontend container
    echo -e "${YELLOW}Checking nginx process in frontend container:${NC}"
    docker exec ecommerce-cod-frontend ps aux 2>&1 || echo "Cannot exec into container"

    # Test health endpoint directly
    echo -e "${YELLOW}Testing health endpoint directly:${NC}"
    # Wait a bit for container to initialize
    sleep 5
    docker exec ecommerce-cod-frontend curl -v http://localhost:8080/health 2>&1 || echo "Health check curl failed"

    if [ "$ROLLBACK_ENABLED" = true ]; then
        echo -e "${YELLOW}Initiating rollback due to failed health checks...${NC}"
        rollback_services backend frontend
        echo -e "${RED}Deployment failed and rolled back${NC}"
        exit 1
    else
        exit 1
    fi
fi

echo ""

# Step 7: Cleanup
echo -e "${BLUE}[7/7] Cleaning up old images...${NC}"

# Remove dangling images to free up space
if docker image prune -f > /dev/null 2>&1; then
    echo -e "${GREEN}✓ Old images cleaned up${NC}"
else
    echo -e "${YELLOW}Warning: Failed to clean up old images${NC}"
fi

echo ""
echo -e "${GREEN}╔═══════════════════════════════════════════════════════════════╗${NC}"
echo -e "${GREEN}║   Deployment completed successfully!                          ║${NC}"
echo -e "${GREEN}╚═══════════════════════════════════════════════════════════════╝${NC}"
echo ""
echo -e "${BLUE}Deployment completed at: $(date)${NC}"
echo ""
echo -e "${BLUE}Container Status:${NC}"
docker-compose -p production -f "$COMPOSE_FILE" ps
echo ""
echo -e "${GREEN}All services are running and healthy!${NC}"
