// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "openzeppelin-contracts/access/Ownable.sol";
import {Ownable2Step} from "openzeppelin-contracts/access/Ownable2Step.sol";
import {StocksChain} from "./StocksChain.sol";

/// @notice Latest E8 prices per bytes32 symbol, posted in batches by one oracle authority, plus per-hour low, high
/// and post count used to resolve touch windows. Extremes only record accepted posts.
contract NaryxPriceRelay is Ownable2Step {
    uint256 public constant HOUR = 3600;
    uint256 public constant MAX_FUTURE_SKEW_SECONDS = 30;
    uint256 public constant MAX_EXTREME_BUCKETS = 24;

    struct PriceUpdate {
        bytes32 symbol;
        uint64 priceE8;
        uint64 publishTime;
    }

    struct Latest {
        uint64 priceE8;
        uint64 publishTime;
    }

    struct Extremes {
        uint64 lowE8;
        uint64 highE8;
        uint32 posts;
    }

    address public authority;
    mapping(bytes32 symbol => Latest) private _latest;
    mapping(bytes32 symbol => mapping(uint256 hourStart => Extremes)) private _buckets;

    error UnauthorizedCaller();
    error InvalidAddress();
    error InvalidPrice(bytes32 symbol);
    error FuturePublishTime(bytes32 symbol, uint256 publishTime);
    error NoPrice(bytes32 symbol);
    error StalePrice(bytes32 symbol, uint256 publishTime, uint256 maxAgeSeconds);
    error InvalidHourRange(uint256 fromHour, uint256 toHour);

    event AuthorityChanged(address indexed previousAuthority, address indexed newAuthority);
    event PricePosted(bytes32 indexed symbol, uint256 priceE8, uint256 publishTime);
    event PriceSkipped(bytes32 indexed symbol, uint256 priceE8, uint256 publishTime);

    constructor(address owner_, address authority_) Ownable(owner_) {
        StocksChain.requireSupported();
        if (authority_ == address(0)) revert InvalidAddress();
        authority = authority_;
        emit AuthorityChanged(address(0), authority_);
    }

    function setAuthority(address newAuthority) external onlyOwner {
        if (newAuthority == address(0)) revert InvalidAddress();
        emit AuthorityChanged(authority, newAuthority);
        authority = newAuthority;
    }

    function post(PriceUpdate[] calldata updates) external returns (uint256 accepted) {
        if (msg.sender != authority) revert UnauthorizedCaller();
        for (uint256 i; i < updates.length; ++i) {
            PriceUpdate calldata update = updates[i];
            if (update.priceE8 == 0) revert InvalidPrice(update.symbol);
            if (update.publishTime > block.timestamp + MAX_FUTURE_SKEW_SECONDS) {
                revert FuturePublishTime(update.symbol, update.publishTime);
            }
            Latest storage stored = _latest[update.symbol];
            if (update.publishTime <= stored.publishTime) {
                emit PriceSkipped(update.symbol, update.priceE8, update.publishTime);
                continue;
            }
            stored.priceE8 = update.priceE8;
            stored.publishTime = update.publishTime;

            Extremes storage bucket = _buckets[update.symbol][uint256(update.publishTime) / HOUR * HOUR];
            if (bucket.posts == 0 || update.priceE8 < bucket.lowE8) bucket.lowE8 = update.priceE8;
            if (update.priceE8 > bucket.highE8) bucket.highE8 = update.priceE8;
            ++bucket.posts;
            ++accepted;
            emit PricePosted(update.symbol, update.priceE8, update.publishTime);
        }
    }

    /// @notice Latest price, reverting when none exists or it is older than `maxAgeSeconds`.
    function latest(bytes32 symbol, uint256 maxAgeSeconds)
        external
        view
        returns (uint256 priceE8, uint256 publishTime)
    {
        Latest memory stored = _latest[symbol];
        if (stored.publishTime == 0) revert NoPrice(symbol);
        if (block.timestamp > stored.publishTime && block.timestamp - stored.publishTime > maxAgeSeconds) {
            revert StalePrice(symbol, stored.publishTime, maxAgeSeconds);
        }
        return (stored.priceE8, stored.publishTime);
    }

    /// @notice Latest stored price with no freshness check, for display.
    function peek(bytes32 symbol) external view returns (uint256 priceE8, uint256 publishTime) {
        Latest memory stored = _latest[symbol];
        return (stored.priceE8, stored.publishTime);
    }

    /// @notice Low, high and post count over the hour buckets in [fromHour, toHour). Both bounds are hour-aligned
    /// unix seconds. With no posts, low and high are zero.
    function extremes(bytes32 symbol, uint256 fromHour, uint256 toHour)
        external
        view
        returns (uint256 lowE8, uint256 highE8, uint256 posts)
    {
        if (
            fromHour % HOUR != 0 || toHour % HOUR != 0 || toHour <= fromHour
                || (toHour - fromHour) / HOUR > MAX_EXTREME_BUCKETS
        ) revert InvalidHourRange(fromHour, toHour);
        for (uint256 hourStart = fromHour; hourStart < toHour; hourStart += HOUR) {
            Extremes memory bucket = _buckets[symbol][hourStart];
            if (bucket.posts == 0) continue;
            if (posts == 0 || bucket.lowE8 < lowE8) lowE8 = bucket.lowE8;
            if (bucket.highE8 > highE8) highE8 = bucket.highE8;
            posts += bucket.posts;
        }
    }
}
