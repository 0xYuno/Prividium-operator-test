// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// Test-only settlement token. No cap on the size of a transfer.
contract Cash {
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    event Transfer(address indexed from, address indexed to, uint256 value);

    function mint(address to, uint256 value) external {
        totalSupply += value;
        balanceOf[to] += value;
        emit Transfer(address(0), to, value);
    }

    function transfer(address to, uint256 value) public virtual returns (bool) {
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
        return true;
    }
}

/// The same token with a per-transfer cap enforced by the contract.
contract CappedCash is Cash {
    uint256 public constant CAP = 1_000_000;
    error AboveCap(uint256 value, uint256 cap);

    function transfer(address to, uint256 value) public override returns (bool) {
        if (value > CAP) revert AboveCap(value, CAP);
        return super.transfer(to, value);
    }
}
